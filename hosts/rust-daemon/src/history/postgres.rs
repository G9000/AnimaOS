//! Postgres history store (spec §13.1) over the tables of migration
//! `20260923000000_history_store.sql`.

use std::collections::{HashMap, HashSet};

use async_trait::async_trait;
use sqlx::{Connection, PgConnection, PgPool, Row};

use super::{
    message_ordinal, role_name, search_tokens, searchable_text, to_i64, validate_after_query,
    validate_filtered_message_query, validate_filtered_query, ApprovalPageQuery,
    FilteredMessageSearchQuery, FilteredSessionSearchQuery, HistoryError, HistoryMessage,
    HistoryStore, MessageAfterQuery, MessagePageQuery, UsagePageQuery,
};
use crate::approvals::ApprovalRequest;
use crate::attachments::AttachmentRecord;
use crate::runs::RunRecord;
use crate::schedules::ScheduleFireRecord;
use crate::usage::UsageRecord;

const UPSERT_MESSAGE: &str = "
INSERT INTO history_messages (id, agent_id, session_id, role, text, hidden, created_at_ms, ordinal, record)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
ON CONFLICT (id) DO UPDATE SET
    agent_id = EXCLUDED.agent_id,
    session_id = EXCLUDED.session_id,
    role = EXCLUDED.role,
    text = EXCLUDED.text,
    hidden = EXCLUDED.hidden,
    created_at_ms = EXCLUDED.created_at_ms,
    ordinal = EXCLUDED.ordinal,
    record = EXCLUDED.record";

const UPSERT_RUN: &str = "
INSERT INTO history_runs (id, agent_id, session_id, status, created_at_ms, finished_at_ms, record)
VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (id) DO UPDATE SET
    agent_id = EXCLUDED.agent_id,
    session_id = EXCLUDED.session_id,
    status = EXCLUDED.status,
    created_at_ms = EXCLUDED.created_at_ms,
    finished_at_ms = EXCLUDED.finished_at_ms,
    record = EXCLUDED.record";

const UPSERT_APPROVAL: &str = "
INSERT INTO history_approvals (id, agent_id, session_id, created_at_ms, record)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (id) DO UPDATE SET
    agent_id = EXCLUDED.agent_id,
    session_id = EXCLUDED.session_id,
    created_at_ms = EXCLUDED.created_at_ms,
    record = EXCLUDED.record";

const PAGE_APPROVALS: &str = "
SELECT record FROM history_approvals
WHERE ($1::text IS NULL OR agent_id = $1) AND created_at_ms >= $2
  AND ($3::bigint IS NULL OR created_at_ms < $3 OR (created_at_ms = $3 AND id COLLATE \"C\" < $4))
ORDER BY created_at_ms DESC, id COLLATE \"C\" DESC
LIMIT $5";

/// A stored row keeps its price fields when the same id is written again
/// (spec §11.1: priced when first mirrored); a legacy row without them takes
/// the new ones.
const UPSERT_USAGE: &str = "
INSERT INTO history_usage (id, agent_id, session_id, run_id, created_at_ms, record)
VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT (id) DO UPDATE SET
    agent_id = EXCLUDED.agent_id,
    session_id = EXCLUDED.session_id,
    run_id = EXCLUDED.run_id,
    created_at_ms = EXCLUDED.created_at_ms,
    record = CASE
        WHEN history_usage.record ->> 'pricingSource' IS NOT NULL
        THEN EXCLUDED.record || jsonb_build_object(
            'costMicros', history_usage.record -> 'costMicros',
            'pricingSource', history_usage.record -> 'pricingSource')
        ELSE EXCLUDED.record
    END";

const PAGE_USAGE: &str = "
SELECT record FROM history_usage
WHERE created_at_ms >= $1 AND created_at_ms < $2
  AND ($3::text IS NULL OR agent_id = $3) AND ($4::text IS NULL OR session_id = $4)
  AND ($5::bigint IS NULL OR created_at_ms < $5 OR (created_at_ms = $5 AND id COLLATE \"C\" < $6))
ORDER BY created_at_ms DESC, id COLLATE \"C\" DESC
LIMIT $7";

const UPSERT_SCHEDULE_RUN: &str = "
INSERT INTO history_schedule_runs (id, schedule_id, agent_id, fired_at_ms, record)
VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (id) DO UPDATE SET
    schedule_id = EXCLUDED.schedule_id,
    agent_id = EXCLUDED.agent_id,
    fired_at_ms = EXCLUDED.fired_at_ms,
    record = EXCLUDED.record";

const PAGE_SCHEDULE_RUNS: &str = "
SELECT record FROM history_schedule_runs
WHERE agent_id = $1 AND schedule_id = $2
ORDER BY fired_at_ms DESC, id COLLATE \"C\" DESC
LIMIT $3";

impl From<sqlx::Error> for HistoryError {
    fn from(error: sqlx::Error) -> Self {
        Self::new(error)
    }
}

pub(crate) struct PostgresHistoryStore {
    pool: PgPool,
    owner: Option<crate::profile_owner::ProfileOwner>,
}

impl PostgresHistoryStore {
    pub(crate) fn new(pool: PgPool) -> Self {
        Self { pool, owner: None }
    }

    pub(crate) fn new_owned(pool: PgPool, owner: crate::profile_owner::ProfileOwner) -> Self {
        Self {
            pool,
            owner: Some(owner),
        }
    }

    async fn writer(&self) -> Result<HistoryWriter, HistoryError> {
        Ok(match &self.owner {
            Some(owner) => {
                HistoryWriter::Owned(owner.postgres_writer().await.map_err(HistoryError::new)?)
            }
            None => HistoryWriter::Ephemeral(self.pool.acquire().await?),
        })
    }
}

enum HistoryWriter {
    Owned(crate::profile_owner::OwnedPostgresWriter),
    Ephemeral(sqlx::pool::PoolConnection<sqlx::Postgres>),
}
impl HistoryWriter {
    fn complete(&mut self) -> Result<(), HistoryError> {
        match self {
            Self::Owned(writer) => writer.complete().map_err(HistoryError::new),
            Self::Ephemeral(_) => Ok(()),
        }
    }
}
impl std::ops::Deref for HistoryWriter {
    type Target = PgConnection;
    fn deref(&self) -> &Self::Target {
        match self {
            Self::Owned(writer) => writer,
            Self::Ephemeral(connection) => connection,
        }
    }
}
impl std::ops::DerefMut for HistoryWriter {
    fn deref_mut(&mut self) -> &mut Self::Target {
        match self {
            Self::Owned(writer) => writer,
            Self::Ephemeral(connection) => connection,
        }
    }
}

/// A prefix query in which every word must match: `deploy:* & build:*`.
pub(crate) fn prefix_tsquery(tokens: &[String]) -> String {
    tokens
        .iter()
        .map(|token| format!("{token}:*"))
        .collect::<Vec<_>>()
        .join(" & ")
}

fn decode_row(row: &sqlx::postgres::PgRow) -> Result<HistoryMessage, HistoryError> {
    let record: serde_json::Value = row.try_get("record")?;
    Ok(HistoryMessage {
        agent_id: row.try_get("agent_id")?,
        session_id: row.try_get("session_id")?,
        hidden: row.try_get("hidden")?,
        message: serde_json::from_value(record)?,
    })
}

#[async_trait]
impl HistoryStore for PostgresHistoryStore {
    fn label(&self) -> &'static str {
        "postgres"
    }

    async fn upsert_attachments(&self, rows: &[AttachmentRecord]) -> Result<(), HistoryError> {
        let mut writer = self.writer().await?;
        let mut transaction = writer.begin().await?;
        for row in rows {
            let count = sqlx::query("INSERT INTO history_attachments (id, agent_id, session_id, created_at_ms, record) VALUES ($1,$2,$3,$4,$5)
                ON CONFLICT(id) DO UPDATE SET record = history_attachments.record
                WHERE history_attachments.agent_id = EXCLUDED.agent_id AND history_attachments.session_id = EXCLUDED.session_id
                  AND history_attachments.created_at_ms = EXCLUDED.created_at_ms AND history_attachments.record = EXCLUDED.record")
                .bind(&row.id).bind(&row.agent_id).bind(&row.session_id).bind(to_i64(row.created_at_ms)?).bind(serde_json::to_value(row)?)
                .execute(&mut *transaction).await?.rows_affected();
            if count != 1 {
                return Err(HistoryError::new(super::ATTACHMENT_ID_CONFLICT));
            }
        }
        transaction.commit().await?;
        writer.complete()?;
        Ok(())
    }
    async fn get_attachment(
        &self,
        agent_id: &str,
        attachment_id: &str,
    ) -> Result<Option<AttachmentRecord>, HistoryError> {
        let row =
            sqlx::query("SELECT record FROM history_attachments WHERE agent_id = $1 AND id = $2")
                .bind(agent_id)
                .bind(attachment_id)
                .fetch_optional(&self.pool)
                .await?;
        row.map(|row| {
            let json: serde_json::Value = row.try_get("record")?;
            serde_json::from_value(json).map_err(HistoryError::from)
        })
        .transpose()
    }

    async fn upsert_messages(&self, messages: &[HistoryMessage]) -> Result<(), HistoryError> {
        if messages.is_empty() {
            return Ok(());
        }
        let mut writer = self.writer().await?;
        let mut transaction = writer.begin().await?;
        for row in messages {
            sqlx::query(UPSERT_MESSAGE)
                .bind(&row.message.id)
                .bind(&row.agent_id)
                .bind(&row.session_id)
                .bind(role_name(row.message.role))
                // Indexed (the generated `search` tsvector); a check-in
                // prompt's scheduler suffix is stripped so it can't match
                // every search (review fix, M2 fix round 1), and the text is
                // capped to MAX_INDEXED_TEXT_BYTES so one huge message can't
                // fail tsvector generation, which errors past ~1 MB of
                // distinct words (final fix wave item B). `record` keeps the
                // full message.
                .bind(searchable_text(&row.message))
                .bind(row.hidden)
                .bind(to_i64(row.message.created_at_ms)?)
                .bind(to_i64(message_ordinal(&row.message.id))?)
                .bind(serde_json::to_value(&row.message)?)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        writer.complete()?;
        Ok(())
    }

    async fn upsert_runs(&self, runs: &[RunRecord]) -> Result<(), HistoryError> {
        if runs.is_empty() {
            return Ok(());
        }
        let mut writer = self.writer().await?;
        let mut transaction = writer.begin().await?;
        for run in runs {
            let status = serde_json::to_value(run.status)?
                .as_str()
                .unwrap_or("unknown")
                .to_string();
            sqlx::query(UPSERT_RUN)
                .bind(&run.id)
                .bind(&run.agent_id)
                .bind(&run.session_id)
                .bind(status)
                .bind(to_i64(run.created_at_ms)?)
                .bind(run.finished_at_ms.map(to_i64).transpose()?)
                .bind(serde_json::to_value(run)?)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        writer.complete()?;
        Ok(())
    }

    async fn upsert_approvals(&self, approvals: &[ApprovalRequest]) -> Result<(), HistoryError> {
        if approvals.is_empty() {
            return Ok(());
        }
        let mut writer = self.writer().await?;
        let mut transaction = writer.begin().await?;
        for approval in approvals {
            sqlx::query(UPSERT_APPROVAL)
                .bind(&approval.id)
                .bind(&approval.agent_id)
                .bind(&approval.session_id)
                .bind(to_i64(approval.created_at_ms)?)
                .bind(serde_json::to_value(approval)?)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        writer.complete()?;
        Ok(())
    }

    async fn get_approval(
        &self,
        approval_id: &str,
    ) -> Result<Option<ApprovalRequest>, HistoryError> {
        let row = sqlx::query("SELECT record FROM history_approvals WHERE id = $1")
            .bind(approval_id)
            .fetch_optional(&self.pool)
            .await?;
        row.map(|row| -> Result<ApprovalRequest, HistoryError> {
            let record: serde_json::Value = row.try_get("record")?;
            Ok(serde_json::from_value(record)?)
        })
        .transpose()
    }

    async fn page_approvals(
        &self,
        query: &ApprovalPageQuery,
    ) -> Result<Vec<ApprovalRequest>, HistoryError> {
        let (before_at, before_id) = match &query.before {
            Some((at_ms, id)) => (Some(to_i64(*at_ms)?), id.clone()),
            None => (None, String::new()),
        };
        let rows = sqlx::query(PAGE_APPROVALS)
            .bind(query.agent_id.as_deref())
            .bind(to_i64(query.since_ms)?)
            .bind(before_at)
            .bind(before_id)
            .bind(i64::try_from(query.limit).unwrap_or(i64::MAX))
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| -> Result<ApprovalRequest, HistoryError> {
                let record: serde_json::Value = row.try_get("record")?;
                Ok(serde_json::from_value(record)?)
            })
            .collect()
    }

    async fn upsert_usage(&self, records: &[UsageRecord]) -> Result<(), HistoryError> {
        if records.is_empty() {
            return Ok(());
        }
        let mut writer = self.writer().await?;
        let mut transaction = writer.begin().await?;
        for record in records {
            sqlx::query(UPSERT_USAGE)
                .bind(&record.id)
                .bind(&record.agent_id)
                .bind(record.session_id.as_deref())
                .bind(record.run_id.as_deref())
                .bind(to_i64(record.created_at_ms)?)
                .bind(serde_json::to_value(record)?)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        writer.complete()?;
        Ok(())
    }

    async fn page_usage(&self, query: &UsagePageQuery) -> Result<Vec<UsageRecord>, HistoryError> {
        let (before_at, before_id) = match &query.before {
            Some((at_ms, id)) => (Some(to_i64(*at_ms)?), id.clone()),
            None => (None, String::new()),
        };
        let rows = sqlx::query(PAGE_USAGE)
            .bind(to_i64(query.from_ms)?)
            .bind(to_i64(query.to_ms)?)
            .bind(query.agent_id.as_deref())
            .bind(query.session_id.as_deref())
            .bind(before_at)
            .bind(before_id)
            .bind(i64::try_from(query.limit).unwrap_or(i64::MAX))
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| -> Result<UsageRecord, HistoryError> {
                let record: serde_json::Value = row.try_get("record")?;
                Ok(serde_json::from_value(record)?)
            })
            .collect()
    }

    async fn upsert_schedule_runs(&self, fires: &[ScheduleFireRecord]) -> Result<(), HistoryError> {
        if fires.is_empty() {
            return Ok(());
        }
        let mut writer = self.writer().await?;
        let mut transaction = writer.begin().await?;
        for fire in fires {
            sqlx::query(UPSERT_SCHEDULE_RUN)
                .bind(&fire.id)
                .bind(&fire.schedule_id)
                .bind(&fire.agent_id)
                .bind(to_i64(fire.fired_at_ms)?)
                .bind(serde_json::to_value(fire)?)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        writer.complete()?;
        Ok(())
    }

    async fn page_schedule_runs(
        &self,
        agent_id: &str,
        schedule_id: &str,
        limit: usize,
    ) -> Result<Vec<ScheduleFireRecord>, HistoryError> {
        let rows = sqlx::query(PAGE_SCHEDULE_RUNS)
            .bind(agent_id)
            .bind(schedule_id)
            .bind(i64::try_from(limit).unwrap_or(i64::MAX))
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| -> Result<ScheduleFireRecord, HistoryError> {
                let record: serde_json::Value = row.try_get("record")?;
                Ok(serde_json::from_value(record)?)
            })
            .collect()
    }

    async fn existing_message_ids(&self, ids: &[String]) -> Result<HashSet<String>, HistoryError> {
        if ids.is_empty() {
            return Ok(HashSet::new());
        }
        let rows = sqlx::query("SELECT id FROM history_messages WHERE id = ANY($1)")
            .bind(ids.to_vec())
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| row.try_get::<String, _>("id").map_err(HistoryError::from))
            .collect()
    }

    async fn get_message(
        &self,
        agent_id: &str,
        session_id: &str,
        message_id: &str,
    ) -> Result<Option<HistoryMessage>, HistoryError> {
        let row = sqlx::query(
            "SELECT agent_id, session_id, hidden, record FROM history_messages
             WHERE id = $1 AND agent_id = $2 AND session_id = $3",
        )
        .bind(message_id)
        .bind(agent_id)
        .bind(session_id)
        .fetch_optional(&self.pool)
        .await?;
        row.as_ref().map(decode_row).transpose()
    }

    async fn get_run(&self, run_id: &str) -> Result<Option<RunRecord>, HistoryError> {
        let row = sqlx::query("SELECT record FROM history_runs WHERE id = $1")
            .bind(run_id)
            .fetch_optional(&self.pool)
            .await?;
        row.map(|row| -> Result<RunRecord, HistoryError> {
            let record: serde_json::Value = row.try_get("record")?;
            Ok(serde_json::from_value(record)?)
        })
        .transpose()
    }

    async fn page_messages(
        &self,
        query: &MessagePageQuery,
    ) -> Result<Vec<HistoryMessage>, HistoryError> {
        let limit = i64::try_from(query.limit).unwrap_or(i64::MAX);
        let rows = match &query.before {
            None => {
                sqlx::query(
                    "SELECT agent_id, session_id, hidden, record FROM history_messages
                     WHERE agent_id = $1 AND session_id = $2 AND ($3 OR NOT hidden)
                     ORDER BY created_at_ms DESC, ordinal DESC, id DESC
                     LIMIT $4",
                )
                .bind(&query.agent_id)
                .bind(&query.session_id)
                .bind(query.include_hidden)
                .bind(limit)
                .fetch_all(&self.pool)
                .await?
            }
            Some(before) => {
                sqlx::query(
                    "SELECT agent_id, session_id, hidden, record FROM history_messages
                     WHERE agent_id = $1 AND session_id = $2 AND ($3 OR NOT hidden)
                       AND (created_at_ms, ordinal, id) < ($5, $6, $7)
                     ORDER BY created_at_ms DESC, ordinal DESC, id DESC
                     LIMIT $4",
                )
                .bind(&query.agent_id)
                .bind(&query.session_id)
                .bind(query.include_hidden)
                .bind(limit)
                .bind(to_i64(before.created_at_ms)?)
                .bind(to_i64(before.ordinal)?)
                .bind(&before.id)
                .fetch_all(&self.pool)
                .await?
            }
        };
        rows.iter().map(decode_row).collect()
    }

    async fn page_messages_after(
        &self,
        query: &MessageAfterQuery,
    ) -> Result<Vec<HistoryMessage>, HistoryError> {
        validate_after_query(query)?;
        if query.limit == 0 {
            return Ok(Vec::new());
        }
        let rows = sqlx::query(
            "SELECT agent_id, session_id, hidden, record FROM history_messages
             WHERE agent_id = $1 AND session_id = $2 AND ($3 OR NOT hidden)
               AND (created_at_ms, ordinal, id COLLATE \"C\") > ($4, $5, $6)
             ORDER BY created_at_ms ASC, ordinal ASC, id COLLATE \"C\" ASC LIMIT $7",
        )
        .bind(&query.agent_id)
        .bind(&query.session_id)
        .bind(query.include_hidden)
        .bind(to_i64(query.after.created_at_ms)?)
        .bind(to_i64(query.after.ordinal)?)
        .bind(&query.after.id)
        .bind(query.limit as i64)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(decode_row).collect()
    }

    async fn visible_message_counts(
        &self,
        agent_id: &str,
        session_ids: &[String],
    ) -> Result<HashMap<String, usize>, HistoryError> {
        if session_ids.is_empty() {
            return Ok(HashMap::new());
        }
        let rows = sqlx::query(
            "SELECT session_id, COUNT(*) AS total FROM history_messages
             WHERE agent_id = $1 AND NOT hidden AND session_id = ANY($2)
             GROUP BY session_id",
        )
        .bind(agent_id)
        .bind(session_ids.to_vec())
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|row| -> Result<(String, usize), HistoryError> {
                let total: i64 = row.try_get("total")?;
                Ok((
                    row.try_get::<String, _>("session_id")?,
                    usize::try_from(total).unwrap_or(0),
                ))
            })
            .collect()
    }

    #[cfg(test)]
    async fn search_messages(
        &self,
        agent_ids: &[String],
        query: &str,
        limit: usize,
    ) -> Result<Vec<HistoryMessage>, HistoryError> {
        let tokens = search_tokens(query);
        if tokens.is_empty() || agent_ids.is_empty() {
            return Ok(Vec::new());
        }
        let rows = sqlx::query(
            "SELECT agent_id, session_id, hidden, record FROM history_messages
             WHERE search @@ to_tsquery('simple', $1) AND NOT hidden AND agent_id = ANY($2)
             ORDER BY created_at_ms DESC, ordinal DESC, id DESC
             LIMIT $3",
        )
        .bind(prefix_tsquery(&tokens))
        .bind(agent_ids.to_vec())
        .bind(i64::try_from(limit).unwrap_or(i64::MAX))
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(decode_row).collect()
    }

    async fn search_sessions(
        &self,
        agent_ids: &[String],
        query: &str,
        limit: usize,
    ) -> Result<Vec<HistoryMessage>, HistoryError> {
        let tokens = search_tokens(query);
        if tokens.is_empty() || agent_ids.is_empty() {
            return Ok(Vec::new());
        }
        // `DISTINCT ON` picks the newest row per (agent, session) before the
        // session limit applies (Controller ruling, M2 pre-flight audit).
        let rows = sqlx::query(
            "SELECT agent_id, session_id, hidden, record FROM (
                 SELECT DISTINCT ON (agent_id, session_id)
                        agent_id, session_id, hidden, record, created_at_ms, ordinal, id
                 FROM history_messages
                 WHERE search @@ to_tsquery('simple', $1) AND NOT hidden AND agent_id = ANY($2)
                 ORDER BY agent_id, session_id, created_at_ms DESC, ordinal DESC, id DESC
             ) ranked
             ORDER BY created_at_ms DESC, ordinal DESC, id DESC
             LIMIT $3",
        )
        .bind(prefix_tsquery(&tokens))
        .bind(agent_ids.to_vec())
        .bind(i64::try_from(limit).unwrap_or(i64::MAX))
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(decode_row).collect()
    }

    async fn search_messages_filtered(
        &self,
        query: &FilteredMessageSearchQuery,
    ) -> Result<Vec<HistoryMessage>, HistoryError> {
        validate_filtered_message_query(query)?;
        let tokens = search_tokens(&query.query);
        if tokens.is_empty() || query.session_ids.is_empty() || query.limit == 0 {
            return Ok(Vec::new());
        }
        let rows = sqlx::query(
            "SELECT agent_id, session_id, hidden, record FROM history_messages
             WHERE search @@ to_tsquery('simple', $1) AND agent_id = $2 AND session_id = ANY($3)
               AND NOT (id = ANY($4)) AND NOT hidden AND role <> 'system'
               AND ($5::bigint IS NULL OR created_at_ms >= $5)
               AND ($6::bigint IS NULL OR created_at_ms < $6)
             ORDER BY created_at_ms DESC, ordinal DESC, id COLLATE \"C\" DESC LIMIT $7",
        )
        .bind(prefix_tsquery(&tokens))
        .bind(&query.agent_id)
        .bind(&query.session_ids)
        .bind(&query.excluded_message_ids)
        .bind(query.after_ms.map(to_i64).transpose()?)
        .bind(query.before_ms.map(to_i64).transpose()?)
        .bind(query.limit as i64)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(decode_row).collect()
    }

    async fn search_sessions_filtered(
        &self,
        query: &FilteredSessionSearchQuery,
    ) -> Result<Vec<HistoryMessage>, HistoryError> {
        validate_filtered_query(query)?;
        let tokens = search_tokens(&query.query);
        if tokens.is_empty() || query.session_ids.is_empty() || query.limit == 0 {
            return Ok(Vec::new());
        }
        let rows = sqlx::query(
            "SELECT agent_id, session_id, hidden, record FROM (
                 SELECT DISTINCT ON (agent_id, session_id)
                        agent_id, session_id, hidden, record, created_at_ms, ordinal, id
                 FROM history_messages
                 WHERE search @@ to_tsquery('simple', $1) AND agent_id = $2 AND session_id = ANY($3)
                   AND NOT (id = ANY($4))
                   AND NOT hidden AND role <> 'system'
                   AND ($5::bigint IS NULL OR created_at_ms >= $5)
                   AND ($6::bigint IS NULL OR created_at_ms < $6)
                 ORDER BY agent_id, session_id, created_at_ms DESC, ordinal DESC, id COLLATE \"C\" DESC
             ) ranked
             ORDER BY created_at_ms DESC, ordinal DESC, id COLLATE \"C\" DESC LIMIT $7",
        )
        .bind(prefix_tsquery(&tokens)).bind(&query.agent_id).bind(&query.session_ids)
        .bind(&query.excluded_message_ids)
        .bind(query.after_ms.map(to_i64).transpose()?).bind(query.before_ms.map(to_i64).transpose()?)
        .bind(query.limit as i64).fetch_all(&self.pool).await?;
        rows.iter().map(decode_row).collect()
    }

    async fn delete_session(&self, agent_id: &str, session_id: &str) -> Result<(), HistoryError> {
        let mut writer = self.writer().await?;
        let mut transaction = writer.begin().await?;
        for statement in [
            "DELETE FROM history_messages WHERE agent_id = $1 AND session_id = $2",
            "DELETE FROM history_runs WHERE agent_id = $1 AND session_id = $2",
            "DELETE FROM history_attachments WHERE agent_id = $1 AND session_id = $2",
            "DELETE FROM history_approvals WHERE agent_id = $1 AND session_id = $2",
        ] {
            sqlx::query(statement)
                .bind(agent_id)
                .bind(session_id)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        writer.complete()?;
        Ok(())
    }

    async fn delete_agent(&self, agent_id: &str) -> Result<(), HistoryError> {
        let mut writer = self.writer().await?;
        let mut transaction = writer.begin().await?;
        // Usage rows stay (spec §3.3); approvals and automation fires go with their agent.
        for statement in [
            "DELETE FROM history_messages WHERE agent_id = $1",
            "DELETE FROM history_runs WHERE agent_id = $1",
            "DELETE FROM history_attachments WHERE agent_id = $1",
            "DELETE FROM history_approvals WHERE agent_id = $1",
            "DELETE FROM history_schedule_runs WHERE agent_id = $1",
        ] {
            sqlx::query(statement)
                .bind(agent_id)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        writer.complete()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::conformance::{
        assert_history_store_approval_conformance, assert_history_store_checkin_text_conformance,
        assert_history_store_conformance, assert_history_store_diacritics_conformance,
        assert_history_store_indexed_text_cap_conformance,
        assert_history_store_schedule_run_conformance,
        assert_history_store_session_search_conformance, assert_history_store_usage_conformance,
    };

    #[test]
    fn prefix_queries_join_every_word() {
        assert_eq!(
            prefix_tsquery(&["deploy".to_string(), "build".to_string()]),
            "deploy:* & build:*"
        );
    }

    #[ignore = "requires DATABASE_URL-backed Postgres"]
    #[sqlx::test(migrations = "./migrations")]
    async fn postgres_store_meets_the_conformance_suite(pool: PgPool) {
        let store = PostgresHistoryStore::new(pool);
        assert_history_store_conformance(&store).await;
        crate::history::conformance::assert_history_store_attachment_conformance(&store).await;
        assert_history_store_session_search_conformance(&store).await;
        crate::history::conformance::assert_history_store_m41_conformance(&store).await;
        assert_history_store_checkin_text_conformance(&store).await;
        assert_history_store_indexed_text_cap_conformance(&store).await;
        assert_history_store_diacritics_conformance(&store).await;
        assert_history_store_approval_conformance(&store).await;
        assert_history_store_schedule_run_conformance(&store).await;
        assert_history_store_usage_conformance(&store).await;
        assert_eq!(store.label(), "postgres");
    }
}
