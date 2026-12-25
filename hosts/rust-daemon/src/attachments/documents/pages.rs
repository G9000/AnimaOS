//! Page evidence is derived data, never a new attachment access grant.
use super::{
    admission::read_source_with_slots,
    document_format,
    worker::{DocumentExtractor, WorkerFailure},
};
use crate::attachments::{files::read_attachment_bytes, AttachmentRecord};
use crate::history::HistoryStore;
use anima_core::CancelSignal;
use anima_document_visual::{validate_pdf_evidence, PdfEvidence};
use std::{path::PathBuf, sync::Arc};
use tokio::{sync::Semaphore, time::Instant};

pub(crate) async fn attachment(
    store: &dyn HistoryStore,
    root: PathBuf,
    agent_id: &str,
    session_id: &str,
    record: &AttachmentRecord,
    pages: Vec<u32>,
    extractor: &dyn DocumentExtractor,
    cancel: CancelSignal,
    deadline: Instant,
) -> Result<PdfEvidence, WorkerFailure> {
    attachment_with_slots(
        store,
        root,
        agent_id,
        session_id,
        record,
        pages,
        extractor,
        cancel,
        deadline,
        super::source_read::shared_read_slots(),
    )
    .await
}

pub(crate) async fn attachment_with_slots(
    store: &dyn HistoryStore,
    root: PathBuf,
    agent_id: &str,
    session_id: &str,
    record: &AttachmentRecord,
    pages: Vec<u32>,
    extractor: &dyn DocumentExtractor,
    cancel: CancelSignal,
    deadline: Instant,
    slots: Arc<Semaphore>,
) -> Result<PdfEvidence, WorkerFailure> {
    use anima_service_adapters::document_content::DocumentFormat;
    if record.agent_id != agent_id
        || record.session_id != session_id
        || document_format(record) != Some(DocumentFormat::Pdf)
        || record.size > super::MAX_DOCUMENT_INPUT_BYTES
        || !matches!(tokio::time::timeout_at(deadline, store.get_attachment(agent_id, &record.id)).await, Ok(Ok(Some(ref current))) if current == record)
    {
        return Err(WorkerFailure::Unavailable);
    }
    let reader = Arc::new(read_attachment_bytes) as super::admission::SourceReader;
    let bytes = read_source_with_slots(
        root.clone(),
        record.clone(),
        reader.clone(),
        &cancel,
        deadline,
        slots.clone(),
    )
    .await?;
    let evidence = tokio::select! { biased;
        () = cancel.cancelled() => return Err(WorkerFailure::Cancelled),
        () = tokio::time::sleep_until(deadline) => return Err(WorkerFailure::TimedOut),
        value = extractor.inspect_pdf(bytes, pages.clone(), cancel.clone(), Some(deadline)) => value?,
    };
    if evidence.source_sha256 != record.sha256
        || evidence
            .pages
            .iter()
            .map(|page| page.page)
            .collect::<Vec<_>>()
            != pages
        || validate_pdf_evidence(&evidence).is_err()
    {
        return Err(WorkerFailure::InvalidOutput);
    }
    read_source_with_slots(root, record.clone(), reader, &cancel, deadline, slots).await?;
    if cancel.is_cancelled() {
        return Err(WorkerFailure::Cancelled);
    }
    if Instant::now() >= deadline {
        return Err(WorkerFailure::TimedOut);
    }
    if !matches!(tokio::time::timeout_at(deadline, store.get_attachment(agent_id, &record.id)).await, Ok(Ok(Some(ref current))) if current == record)
    {
        return Err(WorkerFailure::Unavailable);
    }
    if Instant::now() >= deadline {
        return Err(WorkerFailure::TimedOut);
    }
    Ok(evidence)
}

// Strip this legacy marker from stored transcripts and external inputs.
pub(crate) use anima_service_adapters::document_visuals::WORKSPACE_DOCUMENT_VISUALS_KEY as WORKSPACE_VISUALS_KEY;
