//! Native programmatic-tool broker. Physical interpreter ownership is separate.
mod broker;
mod config;
mod service;
mod transport;
mod windows;
mod worker;

pub(crate) use broker::{Broker, BrokerDisposition, BrokerReply, RpcGrantFence};
#[cfg(test)]
pub(crate) use broker::{BrokerCredentials, BrokerError};
pub(crate) use config::{ToolRpcConfig, PYTHON_PATH_ENV};
pub(crate) use service::{reviewable_arguments, ToolRpcService};

#[cfg(test)]
mod tests;
