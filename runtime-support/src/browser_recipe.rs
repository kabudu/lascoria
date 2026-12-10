//! Declarative browser checks shared by the desktop runner and the supervisor.
use serde::{Deserialize, Serialize};
use std::fmt;

pub const STEP_LIMIT: usize = 8;
const LABEL_LIMIT: usize = 160;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Recipe {
    steps: Vec<String>,
    expected: String,
}

#[derive(Debug)]
pub enum RecipeError {
    Steps,
    Label,
}

impl fmt::Display for RecipeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Steps => write!(f, "Select one to eight recorded presses."),
            Self::Label => write!(
                f,
                "Use one line of up to 160 bytes for each label and the expected text."
            ),
        }
    }
}

impl std::error::Error for RecipeError {}

fn label(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= LABEL_LIMIT
        && value.trim() == value
        && !value.chars().any(char::is_control)
}

impl Recipe {
    pub fn new(steps: Vec<String>, expected: String) -> Result<Self, RecipeError> {
        let recipe = Self { steps, expected };
        recipe.validate()?;
        Ok(recipe)
    }

    /// Also required for inputs deserialized from an older runtime or persisted record.
    pub fn validate(&self) -> Result<(), RecipeError> {
        if self.steps.is_empty() || self.steps.len() > STEP_LIMIT {
            return Err(RecipeError::Steps);
        }
        if !self.steps.iter().all(|step| label(step)) || !label(&self.expected) {
            return Err(RecipeError::Label);
        }
        Ok(())
    }

    pub fn steps(&self) -> &[String] {
        &self.steps
    }

    pub fn expected(&self) -> &str {
        &self.expected
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "camelCase", deny_unknown_fields)]
pub enum ReplayResult {
    Passed { completed: u8 },
    Failed { completed: u8 },
    Blocked { completed: u8, reason: ReplayBlock },
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReplayBlock {
    PreviewChanged,
    InvalidCheck,
    PageTooComplex,
    ResultAlreadyVisible,
    ButtonUnavailable,
}

impl ReplayResult {
    pub fn matches(&self, recipe: &Recipe) -> bool {
        let count = recipe.steps().len();
        match *self {
            Self::Passed { completed } | Self::Failed { completed } => {
                usize::from(completed) == count
            }
            Self::Blocked { completed, .. } => usize::from(completed) <= count,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_a_short_repeatable_journey_and_refuses_unbounded_or_empty_values() {
        let steps = vec!["Open details".into(), "Close".into(), "Open details".into()];
        let recipe = Recipe::new(steps.clone(), "Details visible".into()).unwrap();
        assert_eq!(recipe.steps(), steps);
        assert_eq!(recipe.expected(), "Details visible");
        assert!(matches!(
            Recipe::new(vec!["Next".into(); STEP_LIMIT + 1], "Done".into()),
            Err(RecipeError::Steps)
        ));
        assert!(matches!(
            Recipe::new(vec!["Next".into()], "wrong\nvalue".into()),
            Err(RecipeError::Label)
        ));
        assert!(matches!(
            Recipe::new(vec!["é".repeat(81)], "Done".into()),
            Err(RecipeError::Label)
        ));
    }
}
