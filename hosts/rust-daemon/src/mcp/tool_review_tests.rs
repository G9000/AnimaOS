//! A server upgrade changes a reviewed tool. Shared recall stops until the
//! owner reviews the new version, and says so.
use super::*;

async fn upgraded() -> (Fixture, anima_core::AgentState, McpConnectionView) {
    let pet = memory("Household pets", "My cat is called Vega.");
    let (f, agent) = selection_fixture(vec![pet.clone()], vec![pet], vec![]).await;
    {
        let mut guard = f.state.write().await;
        guard.approvals.set_policy(
            &f.agent,
            crate::approvals::ApprovalPolicy {
                exec: crate::approvals::PolicyAction::Allow,
                ..Default::default()
            },
        );
        f.manager
            .refresh_agent_permissions(&guard, &f.agent)
            .unwrap();
    }
    let session = f.factory.sessions.lock().unwrap()[0].clone();
    session.changed_schema.store(true, Ordering::SeqCst);
    let id = agent_connection(&agent);
    let view = f.manager.get(&f.agent, &id).await.unwrap();
    let view = f
        .manager
        .discover(&f.agent, &id, view.record.version)
        .await
        .unwrap();
    (f, agent, view)
}

fn agent_connection(agent: &anima_core::AgentState) -> String {
    crate::memory_provider::binding::binding(&agent.config)
        .unwrap()
        .unwrap()
        .connection_id
}

async fn review_context_reader(f: &Fixture, view: &McpConnectionView) -> McpConnectionView {
    let updated = view
        .candidates
        .iter()
        .find(|tool| tool.remote_name == "mother_get_context")
        .unwrap();
    f.manager
        .review(
            &f.agent,
            &view.record.id,
            ReviewMcpTool {
                expected_version: view.record.version,
                discovery_id: view.discovery_id.clone().unwrap(),
                descriptor_digest: updated.descriptor_digest.clone(),
            },
        )
        .await
        .unwrap()
}

async fn load(
    f: &Fixture,
    manager: &McpManager,
    agent: &anima_core::AgentState,
) -> Arc<crate::workspace_context::WorkspaceRunContext> {
    crate::workspace_context::WorkspaceRunContext::load(
        f.state.clone(),
        Some(manager.clone()),
        agent,
        &run(f),
        CancelSignal::new(),
    )
    .await
}

async fn search(
    source: &crate::workspace_context::WorkspaceRunContext,
    agent: &anima_core::AgentState,
) -> Result<usize, String> {
    let plan =
        crate::memory_provider::mother::RecallPlan::search("cat", "literal", None, &[]).unwrap();
    source
        .search_shared(&agent.id, plan, 4, false)
        .await
        .map(|found| found.items.len())
        .map_err(|error| error.to_string())
}

#[tokio::test]
async fn memory_provider_mother_changed_tool_names_the_review_until_the_owner_does_it() {
    let (f, agent, view) = upgraded().await;
    let source = load(&f, &f.manager, &agent).await;
    let error = search(&source, &agent).await.unwrap_err();
    let context = source.current(&agent).await.reference;
    for text in [&error, &context] {
        assert!(text.contains("mother_get_context"), "{text}");
        assert!(text.contains("Review updated"), "{text}");
        assert!(
            !text.contains("mother_get_record"),
            "unchanged tool: {text}"
        );
    }
    assert!(error.starts_with("Mother shared recall unavailable"));

    review_context_reader(&f, &view).await;
    let source = load(&f, &f.manager, &agent).await;
    assert_eq!(search(&source, &agent).await, Ok(1));
    f.manager.shutdown().await;
}

#[tokio::test]
async fn memory_provider_mother_other_failures_do_not_ask_for_a_review() {
    let pet = memory("Household pets", "My cat is called Vega.");
    let (f, agent) = selection_fixture(vec![pet.clone()], vec![pet], vec![]).await;
    f.factory.sessions.lock().unwrap()[0]
        .fail_calls
        .store(true, Ordering::SeqCst);
    let source = load(&f, &f.manager, &agent).await;
    let error = search(&source, &agent).await.unwrap_err();
    let context = source.current(&agent).await.reference;
    assert!(!error.contains("Review updated"), "{error}");
    assert!(!context.contains("Review updated"), "{context}");
    f.manager.shutdown().await;
}

/// After a restart only the newest approval is granted; the older one must not
/// be the approval that decides whether the connection may reopen.
#[tokio::test]
async fn memory_provider_mother_reconnects_on_the_newest_approval() {
    let (f, mut agent, view) = upgraded().await;
    let view = review_context_reader(&f, &view).await;
    let older = view
        .record
        .reviewed_tools
        .iter()
        .find(|tool| tool.descriptor.remote_name == "mother_get_context")
        .unwrap()
        .alias
        .clone();
    agent.config.tools = Some(
        view.record
            .reviewed_tools
            .iter()
            .filter(|tool| tool.alias != older)
            .map(|tool| tool.tool_descriptor())
            .collect(),
    );
    f.manager.shutdown().await;
    let publication = {
        let mut guard = f.state.write().await;
        guard.restore_agent_config(&f.agent, agent.config.clone());
        // Review mode: the exact grant is what admits the reconnect.
        guard
            .approvals
            .set_policy(&f.agent, crate::approvals::ApprovalPolicy::default());
        guard.mcp_publication.clone()
    };
    let factory = Arc::new(FakeFactory {
        changed_schema_on_connect: true,
        context_result: f.factory.context_result.clone(),
        garden_records: f.factory.garden_records.clone(),
        garden_search_fixture: f.factory.garden_search_fixture.clone(),
        ..Default::default()
    });
    let restarted = McpManager::with_credentials(
        Arc::downgrade(&f.state),
        Arc::new(Mutex::new(())),
        publication,
        factory.clone(),
        f.credentials.clone(),
    );
    f.state.write().await.mcp_manager = Some(restarted.clone());
    let source = load(&f, &restarted, &agent).await;
    assert_eq!(search(&source, &agent).await, Ok(1));
    assert_eq!(factory.connects.load(Ordering::SeqCst), 1);
    restarted.shutdown().await;
}
