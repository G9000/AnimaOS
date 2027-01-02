pub(super) mod edit;
pub(super) mod search;

use anima_core::{AgentState, Content, DataValue, Message, TaskResult, ToolCall};
use futures::future::BoxFuture;
use std::path::Path;

use self::{
    edit::{edit_workspace_file, multi_edit_workspace_file, write_workspace_file},
    search::{glob_workspace_paths, grep_workspace_files, list_workspace_dir, read_workspace_file},
};
use super::{ctx_workspace_root, ToolExecutionContext};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct FileEditOperation {
    pub(super) old_string: String,
    pub(super) new_string: String,
}

pub(super) fn execute_read_file(
    context: ToolExecutionContext,
    _agent: AgentState,
    _user_message: Message,
    tool_call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let file_path = match tool_call.args.get("file_path") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            _ => return TaskResult::error("read_file file_path must be a non-empty string", 0),
        };

        let offset = match tool_call.args.get("offset") {
            Some(DataValue::Number(value)) if value.is_finite() && value.fract() == 0.0 => {
                *value as isize
            }
            Some(DataValue::Number(_)) | Some(_) => {
                return TaskResult::error("read_file offset must be an integer", 0);
            }
            None => 0,
        };

        let limit = match tool_call.args.get("limit") {
            Some(DataValue::Number(value))
                if value.is_finite() && *value >= 0.0 && value.fract() == 0.0 =>
            {
                *value as usize
            }
            Some(DataValue::Number(_)) | Some(_) => {
                return TaskResult::error("read_file limit must be a non-negative integer", 0);
            }
            None => 2_000,
        };

        match read_workspace_file(
            ctx_workspace_root(&context),
            context.text_attachments.as_deref(),
            &file_path,
            offset,
            limit,
            tool_call.args.contains_key("for_use"),
            context.observed_file.as_deref(),
        )
        .await
        {
            Ok((range, Some(version))) => {
                if range.text.is_empty()
                    || (range.next_line.is_some() && !tool_call.args.contains_key("limit"))
                {
                    return TaskResult::error(super::handoff::INCOMPLETE, 0);
                }
                TaskResult::success(
                    Content {
                        text: range.text,
                        attachments: None,
                        metadata: Some(super::handoff::version_metadata(version)),
                    },
                    0,
                )
            }
            Ok((range, None)) => {
                if let Err(reason) =
                    super::handoff::ordinary::observe(&context, &tool_call, &range, offset, limit)
                        .await
                {
                    return TaskResult::error(reason, 0);
                }
                TaskResult::success(
                    Content {
                        text: range.text,
                        attachments: None,
                        metadata: Some(std::collections::BTreeMap::from([(
                            "readFileNextLine".into(),
                            range
                                .next_line
                                .map_or(DataValue::Null, |line| DataValue::Number(line as f64)),
                        )])),
                    },
                    0,
                )
            }
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

pub(super) fn execute_list_dir(
    context: ToolExecutionContext,
    _agent: AgentState,
    _user_message: Message,
    tool_call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let path = match tool_call.args.get("path") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            _ => return TaskResult::error("list_dir path must be a non-empty string", 0),
        };

        match list_workspace_dir(ctx_workspace_root(&context), &path) {
            Ok(text) => TaskResult::success(
                Content {
                    text,
                    attachments: None,
                    metadata: None,
                },
                0,
            ),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

pub(super) fn execute_glob(
    context: ToolExecutionContext,
    _agent: AgentState,
    _user_message: Message,
    tool_call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let pattern = match tool_call.args.get("pattern") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            _ => return TaskResult::error("glob pattern must be a non-empty string", 0),
        };

        let path = match tool_call.args.get("path") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            Some(DataValue::String(_)) => ".".to_string(),
            Some(_) => return TaskResult::error("glob path must be a string", 0),
            None => ".".to_string(),
        };

        match glob_workspace_paths(ctx_workspace_root(&context), &pattern, &path) {
            Ok(text) => TaskResult::success(
                Content {
                    text,
                    attachments: None,
                    metadata: None,
                },
                0,
            ),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

pub(super) fn execute_grep(
    context: ToolExecutionContext,
    _agent: AgentState,
    _user_message: Message,
    tool_call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let pattern = match tool_call.args.get("pattern") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            _ => return TaskResult::error("grep pattern must be a non-empty string", 0),
        };

        let path = match tool_call.args.get("path") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            Some(DataValue::String(_)) => ".".to_string(),
            Some(_) => return TaskResult::error("grep path must be a string", 0),
            None => ".".to_string(),
        };

        let include = match tool_call.args.get("include") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => {
                Some(value.trim().to_string())
            }
            Some(DataValue::String(_)) => None,
            Some(_) => return TaskResult::error("grep include must be a string", 0),
            None => None,
        };

        match grep_workspace_files(
            ctx_workspace_root(&context),
            &pattern,
            &path,
            include.as_deref(),
        ) {
            Ok(text) => TaskResult::success(
                Content {
                    text,
                    attachments: None,
                    metadata: None,
                },
                0,
            ),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

pub(super) fn execute_write_file(
    context: ToolExecutionContext,
    _agent: AgentState,
    _user_message: Message,
    tool_call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let file_path = match tool_call.args.get("file_path") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            _ => return TaskResult::error("write_file file_path must be a non-empty string", 0),
        };

        let content = match tool_call.args.get("content") {
            Some(DataValue::String(value)) => value.clone(),
            _ => return TaskResult::error("write_file content must be a string", 0),
        };

        let workspace = ctx_workspace_root(&context);
        let checkpoint_scope = if context.checkpoint_root.is_some() {
            workspace.and_then(|root| crate::tool_results::workspace_key(root).ok())
        } else {
            None
        };
        let bytes = content.as_bytes().to_vec();
        match context
            .checkpoint_mutate(&tool_call, &file_path, |_| Ok(bytes))
            .await
        {
            Ok(Some(receipt)) => {
                let artifact = checkpoint_scope.and_then(|workspace_key| {
                    artifact_from_write(
                        workspace_key,
                        Path::new(&receipt.path),
                        receipt.observed_sha256.clone(),
                        &content,
                    )
                });
                let mut result = super::checkpoints::mutation_success(
                    format!("Wrote {} chars to {}", content.chars().count(), file_path),
                    Some(receipt),
                );
                attach_write_artifact(&mut result, artifact);
                return result;
            }
            Err(error) => return TaskResult::error(error, 0),
            Ok(None) => {}
        }
        let _source_authority = if let Some(selection) = &context.handoff {
            let (Some(journal), Some(root)) = (context.action_journal.as_ref(), workspace) else {
                return TaskResult::error("Re-read the source in its original workspace.", 0);
            };
            let authorize = async {
                let tx = journal.source_transaction().await;
                let guard = journal
                    .document_revalidate_now(root, &tool_call, context.action_approved)
                    .await?;
                selection.claim(&context, &guard, &tool_call)?;
                Ok::<_, String>((tx, guard))
            };
            match authorize.await {
                Ok(guard) => Some(guard),
                Err(reason) => return TaskResult::error(reason, 0),
            }
        } else {
            None
        };
        if let Err(reason) = super::handoff::check_write(&context, &tool_call) {
            return TaskResult::error(reason, 0);
        }
        match write_workspace_file(workspace, &file_path, &content) {
            Ok((text, artifact)) => {
                let mut result = TaskResult::success(
                    Content {
                        text,
                        ..Content::default()
                    },
                    0,
                );
                attach_write_artifact(&mut result, artifact);
                result
            }
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

fn artifact_from_write(
    workspace_key: String,
    relative: &Path,
    sha256: String,
    content: &str,
) -> Option<crate::jobs::JobArtifactFile> {
    let path = relative
        .components()
        .map(|component| component.as_os_str().to_str())
        .collect::<Option<Vec<_>>>()?
        .join("/");
    if !crate::routes::workspace_report_download_allowed(&path, content) {
        return None;
    }
    let file = crate::jobs::JobArtifactFile {
        path,
        sha256,
        workspace_key,
    };
    file.valid().then_some(file)
}

fn attach_write_artifact(
    result: &mut TaskResult<Content>,
    artifact: Option<crate::jobs::JobArtifactFile>,
) {
    if let Some((content, artifact)) = result.data.as_mut().zip(artifact) {
        if let Ok(json) = serde_json::to_string(&artifact) {
            content
                .metadata
                .get_or_insert_with(Default::default)
                .insert(
                    crate::jobs::JOB_ARTIFACT_METADATA.into(),
                    DataValue::String(json),
                );
        }
    }
}

pub(super) fn execute_edit_file(
    context: ToolExecutionContext,
    _agent: AgentState,
    _user_message: Message,
    tool_call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let file_path = match tool_call.args.get("file_path") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            _ => return TaskResult::error("edit_file file_path must be a non-empty string", 0),
        };

        let old_string = match tool_call.args.get("old_string") {
            Some(DataValue::String(value)) => value.clone(),
            _ => return TaskResult::error("edit_file old_string must be a string", 0),
        };

        let new_string = match tool_call.args.get("new_string") {
            Some(DataValue::String(value)) => value.clone(),
            _ => return TaskResult::error("edit_file new_string must be a string", 0),
        };

        let prepare = {
            let (path, old, new) = (file_path.clone(), old_string.clone(), new_string.clone());
            let observed = context.observed_file.clone();
            move |bytes: Option<&[u8]>| {
                let edited = edit::prepare_edit_bytes(bytes, &old, &new, &path)?;
                if let Some(probe) = &observed {
                    probe.record(&edited);
                }
                Ok(edited)
            }
        };
        match context
            .checkpoint_mutate(&tool_call, &file_path, prepare)
            .await
        {
            Ok(Some(receipt)) => {
                return super::checkpoints::mutation_success(
                    format!("Edited {}", file_path),
                    Some(receipt),
                )
            }
            Err(error) => return TaskResult::error(error, 0),
            Ok(None) => {}
        }
        match edit_workspace_file(
            ctx_workspace_root(&context),
            &file_path,
            &old_string,
            &new_string,
            context.observed_file.as_deref(),
        ) {
            Ok(text) => TaskResult::success(
                Content {
                    text,
                    attachments: None,
                    metadata: None,
                },
                0,
            ),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}

pub(super) fn execute_multi_edit(
    context: ToolExecutionContext,
    _agent: AgentState,
    _user_message: Message,
    tool_call: ToolCall,
) -> BoxFuture<'static, TaskResult<Content>> {
    Box::pin(async move {
        let file_path = match tool_call.args.get("file_path") {
            Some(DataValue::String(value)) if !value.trim().is_empty() => value.trim().to_string(),
            _ => return TaskResult::error("multi_edit file_path must be a non-empty string", 0),
        };

        let edits = match tool_call.args.get("edits") {
            Some(DataValue::Array(values)) if values.is_empty() => {
                return TaskResult::error("No edits provided", 0);
            }
            Some(DataValue::Array(values)) => {
                let mut edits = Vec::with_capacity(values.len());
                for value in values {
                    let DataValue::Object(object) = value else {
                        return TaskResult::error(
                            "multi_edit edits must be objects with old_string and new_string",
                            0,
                        );
                    };

                    let old_string = match object.get("old_string") {
                        Some(DataValue::String(value)) => value.clone(),
                        _ => {
                            return TaskResult::error(
                                "multi_edit edits must include string old_string values",
                                0,
                            )
                        }
                    };
                    let new_string = match object.get("new_string") {
                        Some(DataValue::String(value)) => value.clone(),
                        _ => {
                            return TaskResult::error(
                                "multi_edit edits must include string new_string values",
                                0,
                            )
                        }
                    };

                    edits.push(FileEditOperation {
                        old_string,
                        new_string,
                    });
                }
                edits
            }
            _ => return TaskResult::error("multi_edit edits must be a non-empty array", 0),
        };

        let prepare = {
            let (path, edits) = (file_path.clone(), edits.clone());
            let observed = context.observed_file.clone();
            move |bytes: Option<&[u8]>| {
                let edited = edit::prepare_multi_edit_bytes(bytes, &edits, &path)?;
                if let Some(probe) = &observed {
                    probe.record(&edited);
                }
                Ok(edited)
            }
        };
        match context
            .checkpoint_mutate(&tool_call, &file_path, prepare)
            .await
        {
            Ok(Some(receipt)) => {
                return super::checkpoints::mutation_success(
                    format!("Applied {} edit(s) to {}", edits.len(), file_path),
                    Some(receipt),
                )
            }
            Err(error) => return TaskResult::error(error, 0),
            Ok(None) => {}
        }
        match multi_edit_workspace_file(
            ctx_workspace_root(&context),
            &file_path,
            &edits,
            context.observed_file.as_deref(),
        ) {
            Ok(text) => TaskResult::success(
                Content {
                    text,
                    attachments: None,
                    metadata: None,
                },
                0,
            ),
            Err(error) => TaskResult::error(error, 0),
        }
    })
}
