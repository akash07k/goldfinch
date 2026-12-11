use std::{collections::BTreeMap, io};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FeedbackKind {
    Input,
    Error,
    Completion,
    Stopped,
    Thinking,
    ToolStart,
    ToolFinish,
    Submission,
    Queue,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum SoundOrder {
    SoundFirst,
    Simultaneous,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConversationFeedback {
    pub kind: FeedbackKind,
    #[serde(default, deserialize_with = "crate::control_message::present_string")]
    pub session_id: Option<String>,
    #[serde(default, deserialize_with = "crate::control_message::present_string")]
    pub session_label: Option<String>,
    #[serde(default, deserialize_with = "crate::control_message::present_string")]
    pub operation_id: Option<String>,
    pub message: String,
    pub foreground_message: Option<String>,
    pub completion: bool,
    pub speech: bool,
    pub sound: bool,
    pub sound_order: SoundOrder,
    pub sound_theme: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackOffer {
    pub connection: String,
    pub id: String,
    pub message: String,
    pub session_id: Option<String>,
    pub kind: FeedbackKind,
    pub foreground_message: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Delivery {
    pub id: u64,
    pub feedback: ConversationFeedback,
    pub(crate) session_generation: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DetailField {
    pub label: String,
    pub value: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum AnnouncementDetails {
    Fields {
        title: String,
        fields: Vec<DetailField>,
    },
    Text {
        title: String,
        text: String,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Announcement {
    #[serde(skip_serializing)]
    pub id: u64,
    pub message: String,
    pub details: Option<AnnouncementDetails>,
    #[serde(skip)]
    pub(crate) delivery: Option<Delivery>,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Route {
    Foreground(Delivery),
    Native(Delivery),
    Stored(Delivery),
}

#[derive(Debug, Eq, PartialEq)]
pub enum Claim {
    Granted,
    Native(Delivery),
    Unavailable,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Acknowledgment {
    Delivered(Delivery),
    Native(Delivery),
}

#[derive(Debug, Eq, PartialEq)]
pub enum Interrupted {
    Native(Delivery),
    Uncertain(Delivery),
}

enum Pending {
    Offered(Delivery),
    Claimed(Delivery),
}

#[derive(Default)]
pub struct FeedbackCoordinator {
    sequence: crate::feedback_sequence::FeedbackSequence,
    next_frontend: u64,
    frontend: Option<u64>,
    pending: BTreeMap<u64, Pending>,
    uncertain: BTreeMap<u64, Delivery>,
    latest: Option<Announcement>,
}

impl FeedbackCoordinator {
    pub fn connect_frontend(&mut self) -> io::Result<(u64, Vec<Interrupted>)> {
        let next = self
            .next_frontend
            .checked_add(1)
            .ok_or_else(|| io::Error::other("Feedback connection sequence exhausted"))?;
        let interrupted = self.frontend_disconnected();
        self.next_frontend = next;
        self.frontend = Some(next);
        Ok((next, interrupted))
    }

    pub fn disconnect_frontend(&mut self, frontend: u64) -> io::Result<Vec<Interrupted>> {
        self.require_frontend(frontend)?;
        Ok(self.frontend_disconnected())
    }

    pub fn claim_frontend(
        &mut self,
        frontend: u64,
        id: u64,
        foreground: bool,
    ) -> io::Result<Claim> {
        self.require_frontend(frontend)?;
        if !self.pending.contains_key(&id) {
            return Ok(Claim::Unavailable);
        }
        self.claim(id, foreground)
    }

    pub fn acknowledge_frontend(
        &mut self,
        frontend: u64,
        id: u64,
        delivered: bool,
        shortened: bool,
    ) -> io::Result<Acknowledgment> {
        self.require_frontend(frontend)?;
        self.acknowledge(id, delivered, shortened)
    }

    fn require_frontend(&self, frontend: u64) -> io::Result<()> {
        if self.frontend == Some(frontend) {
            Ok(())
        } else {
            Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Feedback connection is no longer active",
            ))
        }
    }

    pub fn accept(
        &mut self,
        feedback: ConversationFeedback,
        foreground: bool,
    ) -> io::Result<Route> {
        let delivery = self.prepare(feedback, None)?;
        Ok(self.route(delivery, foreground))
    }

    pub(crate) fn prepare(
        &mut self,
        feedback: ConversationFeedback,
        session_generation: Option<u64>,
    ) -> io::Result<Delivery> {
        if feedback.session_id.as_ref().is_some_and(String::is_empty)
            || feedback.session_label.as_deref().is_some_and(str::is_empty)
            || (feedback.session_label.is_some() && feedback.session_id.is_none())
            || feedback.operation_id.as_ref().is_some_and(String::is_empty)
            || (feedback.session_id.is_some() == feedback.operation_id.is_some())
            || (feedback.session_id.is_none()
                && (!matches!(
                    feedback.kind,
                    FeedbackKind::Error | FeedbackKind::Completion
                ) || feedback.foreground_message.is_some()))
            || feedback.message.is_empty()
            || feedback
                .foreground_message
                .as_ref()
                .is_some_and(String::is_empty)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid feedback",
            ));
        }
        let delivery = Delivery {
            id: self.next_sequence()?,
            feedback,
            session_generation,
        };
        if delivery.feedback.speech {
            self.latest = Some(Announcement {
                id: delivery.id,
                message: delivery.feedback.message.clone(),
                details: None,
                delivery: Some(delivery.clone()),
            });
        }
        Ok(delivery)
    }

    pub(crate) fn route(&mut self, delivery: Delivery, foreground: bool) -> Route {
        if !delivery.feedback.speech {
            return Route::Stored(delivery);
        }
        if self.frontend.is_some() && foreground {
            self.pending
                .insert(delivery.id, Pending::Offered(delivery.clone()));
            Route::Foreground(delivery)
        } else {
            Route::Native(delivery)
        }
    }

    fn claim(&mut self, id: u64, foreground: bool) -> io::Result<Claim> {
        let pending = self.pending.remove(&id).ok_or_else(invalid_transition)?;
        match pending {
            Pending::Offered(delivery) if foreground => {
                self.pending.insert(id, Pending::Claimed(delivery));
                Ok(Claim::Granted)
            }
            Pending::Offered(delivery) => Ok(Claim::Native(delivery)),
            claimed @ Pending::Claimed(_) => {
                self.pending.insert(id, claimed);
                Err(invalid_transition())
            }
        }
    }

    fn acknowledge(
        &mut self,
        id: u64,
        delivered: bool,
        shortened: bool,
    ) -> io::Result<Acknowledgment> {
        if shortened
            && (!delivered
                || !matches!(self.pending.get(&id), Some(Pending::Claimed(delivery))
                    if delivery.feedback.foreground_message.is_some()))
        {
            return Err(invalid_transition());
        }
        let pending = self.pending.remove(&id).ok_or_else(invalid_transition)?;
        match pending {
            Pending::Claimed(delivery) if delivered => {
                if shortened
                    && let Some(message) = &delivery.feedback.foreground_message
                    && let Some(latest) = self.latest.as_mut().filter(|latest| latest.id == id)
                {
                    latest.message = message.clone();
                }
                Ok(Acknowledgment::Delivered(delivery))
            }
            Pending::Claimed(delivery) => Ok(Acknowledgment::Native(delivery)),
            offered @ Pending::Offered(_) => {
                self.pending.insert(id, offered);
                Err(invalid_transition())
            }
        }
    }

    fn frontend_disconnected(&mut self) -> Vec<Interrupted> {
        self.frontend = None;
        std::mem::take(&mut self.pending)
            .into_values()
            .map(|pending| match pending {
                Pending::Offered(delivery) => Interrupted::Native(delivery),
                Pending::Claimed(delivery) => {
                    self.uncertain.insert(delivery.id, delivery.clone());
                    Interrupted::Uncertain(delivery)
                }
            })
            .collect()
    }

    pub fn uncertain(&self) -> impl Iterator<Item = &Delivery> {
        self.uncertain.values()
    }

    pub fn foreground_lost(&mut self) -> Vec<Delivery> {
        let mut native = Vec::new();
        self.pending.retain(|_, pending| match pending {
            Pending::Offered(delivery) => {
                native.push(delivery.clone());
                false
            }
            Pending::Claimed(_) => true,
        });
        native
    }

    pub fn remember_foreground(
        &mut self,
        message: String,
        details: Option<AnnouncementDetails>,
    ) -> io::Result<()> {
        validate_announcement(&message)?;
        let id = self.next_sequence()?;
        self.remember_foreground_at(id, message, details)
    }

    pub fn remember_foreground_at(
        &mut self,
        id: u64,
        message: String,
        details: Option<AnnouncementDetails>,
    ) -> io::Result<()> {
        validate_announcement(&message)?;
        if id == 0 || id > self.sequence.current() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid announcement sequence",
            ));
        }
        if self.latest.as_ref().is_some_and(|latest| latest.id >= id) {
            return Ok(());
        }
        self.latest = Some(Announcement {
            id,
            message,
            details,
            delivery: None,
        });
        Ok(())
    }

    pub fn latest(&self) -> Option<&Announcement> {
        self.latest.as_ref()
    }

    #[cfg(windows)]
    pub fn document(&self) -> u64 {
        self.sequence.document()
    }

    #[cfg(windows)]
    pub fn sequence_matches(&self, document: u64, sequence: u64) -> bool {
        self.sequence.document() == document && self.sequence.current() == sequence
    }

    #[cfg(windows)]
    pub fn reset_document(&mut self) -> io::Result<()> {
        self.sequence.reset_document()
    }

    #[cfg(windows)]
    pub fn install_shared_sequence(
        &mut self,
        document: u64,
        shared: crate::feedback_sequence::SharedCounter,
    ) -> io::Result<()> {
        self.sequence.install_shared(document, shared)
    }

    #[cfg(windows)]
    pub fn remember_foreground_for_document(
        &mut self,
        document: u64,
        id: u64,
        message: String,
        details: Option<AnnouncementDetails>,
    ) -> io::Result<()> {
        if self.sequence.document() != document {
            return Err(io::Error::other(
                "The feedback document is no longer active",
            ));
        }
        self.remember_foreground_at(id, message, details)
    }

    fn next_sequence(&mut self) -> io::Result<u64> {
        self.sequence.next()
    }
}

fn validate_announcement(message: &str) -> io::Result<()> {
    if message.is_empty() {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid announcement",
        ))
    } else {
        Ok(())
    }
}

fn invalid_transition() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "Invalid feedback handoff")
}

#[cfg(test)]
#[path = "feedback_coordinator_sequence_tests.rs"]
mod sequence_tests;

#[cfg(test)]
#[path = "feedback_coordinator_order_tests.rs"]
mod order_tests;

#[cfg(test)]
#[path = "feedback_coordinator_tests.rs"]
mod tests;
