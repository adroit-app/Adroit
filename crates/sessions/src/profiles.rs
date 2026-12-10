//! The configured profiles a new operation takes one snapshot of.
use crate::sessions::Agent;
use std::collections::BTreeMap;

#[derive(Clone, Debug)]
pub struct Catalog {
    pub agents: BTreeMap<String, Agent>,
    pub default_profile: Option<String>,
}

impl Catalog {
    pub fn revision(&self) -> String {
        digest(&(&self.agents, &self.default_profile))
    }
}

pub trait Source: Send + Sync {
    fn read(&self) -> Result<Catalog, String>;
}

fn digest(value: &impl serde::Serialize) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(
        serde_json::to_vec(value).expect("serializable profile"),
    ))
}

pub fn revision(name: &str, agent: &Agent) -> String {
    digest(&(name, agent))
}

pub(crate) fn check(name: &str, agent: &Agent, expected: Option<&str>) -> Result<(), String> {
    if expected.is_some_and(|expected| expected != revision(name, agent)) {
        return Err("the profile changed; select its kept conversation again".into());
    }
    Ok(())
}

pub(crate) fn namespace(name: &str, agent: Option<&Agent>) -> String {
    match agent {
        Some(agent) => format!("{name}\0{}", revision(name, agent)),
        None => name.to_string(),
    }
}

pub(crate) fn check_saved(
    agent: &Agent,
    saved: Option<&Agent>,
    required: bool,
) -> Result<(), String> {
    if saved.is_some_and(|saved| saved != agent) || (required && saved.is_none()) {
        return Err("the retained conversation has a different profile; open its Adroit session to continue it".into());
    }
    Ok(())
}
