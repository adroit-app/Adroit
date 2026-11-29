//! What the details panel is made of, as the settings place it, and which of
//! its components are the agent's gauges.

pub use adroit_protocol::settings::panel::*;

use super::GaugeKind;

/// Which of the agent's gauges a component is.
pub trait Gauged {
    /// The kind of the agent's gauge it is.
    fn gauge(self) -> Option<GaugeKind>;
}

impl Gauged for Component {
    fn gauge(self) -> Option<GaugeKind> {
        match self {
            Component::Context => Some(GaugeKind::Context),
            Component::SessionLimit => Some(GaugeKind::Session),
            Component::WeekLimit => Some(GaugeKind::Week),
            Component::ModelLimits => Some(GaugeKind::Other),
            _ => None,
        }
    }
}
