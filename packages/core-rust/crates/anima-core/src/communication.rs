use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::Arc;

/// Host-neutral lineage for synchronous agent-to-agent requests.
/// Hosts retain responsibility for identity, permissions, scheduling and storage.
#[derive(Clone, Debug)]
pub struct AgentCommunicationRoute {
    participants: Vec<String>,
    remaining: Arc<AtomicUsize>,
}

pub const MAX_AGENT_COMMUNICATION_HOPS: usize = 3;
pub const MAX_AGENT_COMMUNICATION_REQUESTS: usize = 12;

impl AgentCommunicationRoute {
    pub fn start(sender: impl Into<String>) -> Self {
        Self {
            participants: vec![sender.into()],
            remaining: Arc::new(AtomicUsize::new(MAX_AGENT_COMMUNICATION_REQUESTS)),
        }
    }

    pub fn participants(&self) -> &[String] {
        &self.participants
    }

    pub fn forward(&self, sender: &str, recipient: &str) -> Result<Self, &'static str> {
        if self.participants.last().map(String::as_str) != Some(sender)
            || recipient.trim().is_empty()
        {
            return Err("Invalid communication sender or recipient");
        }
        if self.participants.iter().any(|id| id == recipient) {
            return Err(
                "Agent communication cycle rejected; return your answer to the caller instead",
            );
        }
        if self.participants.len() > MAX_AGENT_COMMUNICATION_HOPS {
            return Err("Agent communication hop limit reached");
        }
        let mut remaining = self.remaining.load(SeqCst);
        loop {
            let next = remaining
                .checked_sub(1)
                .ok_or("Agent communication request budget exhausted")?;
            match self
                .remaining
                .compare_exchange_weak(remaining, next, SeqCst, SeqCst)
            {
                Ok(_) => break,
                Err(actual) => remaining = actual,
            }
        }
        let mut next = self.clone();
        next.participants.push(recipient.into());
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn peers_can_forward_but_cannot_loop_or_forge_sender() {
        let a = AgentCommunicationRoute::start("a");
        assert!(a.forward("other", "b").is_err());
        assert!(a.forward("a", "a").is_err());
        let b = a.forward("a", "b").unwrap();
        assert!(b.forward("b", "a").is_err());
        let c = b.forward("b", "c").unwrap();
        let d = c.forward("c", "d").unwrap();
        assert!(d.forward("d", "e").is_err());
        assert_eq!(a.participants(), &["a"]);
    }
    #[test]
    fn broadcasts_share_a_finite_request_budget() {
        let route = AgentCommunicationRoute::start("a");
        for index in 0..MAX_AGENT_COMMUNICATION_REQUESTS {
            route
                .clone()
                .forward("a", &format!("peer-{index}"))
                .unwrap();
        }
        assert!(route.forward("a", "extra").is_err());
    }

    #[test]
    fn concurrent_forwards_can_only_claim_the_last_request_once() {
        const CONTENDERS: usize = 4;
        let route = AgentCommunicationRoute::start("a");
        for _ in 1..MAX_AGENT_COMMUNICATION_REQUESTS {
            route.forward("a", "b").unwrap();
        }
        let start = std::sync::Barrier::new(CONTENDERS);
        let granted = std::thread::scope(|scope| {
            let attempts = [(); CONTENDERS].map(|_| {
                scope.spawn(|| {
                    start.wait();
                    usize::from(route.forward("a", "b").is_ok())
                })
            });
            attempts
                .map(|attempt| attempt.join().unwrap())
                .iter()
                .sum::<usize>()
        });
        assert_eq!(granted, 1);
        assert!(route.forward("a", "b").is_err());
    }
}
