//! One capability policy for discovery, dispatch and case-scoped approvals.
//! The host supplies the authenticated case and channel, never the tool caller.
use super::{err, invalid, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tool {
    Features,
    ImSend,
    Workspace,
    CreateCase,
    CaseContext,
    CaseMaterial,
    ArchiveMaterial,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    Desktop,
    Remote,
}

#[derive(Clone, Copy)]
pub struct Scope<'a> {
    case: Option<&'a str>,
    channel: Channel,
}

#[derive(Debug, PartialEq, Eq)]
pub enum OwnerReview {
    Read,
    Material,
    Confirm,
    Desktop,
}

impl<'a> Scope<'a> {
    pub fn new(case: &'a str, channel: Channel) -> Self {
        let case = Uuid::parse_str(case)
            .ok()
            .filter(|id| !id.is_nil())
            .map(|_| case);
        Self { case, channel }
    }

    fn permits(self, tool: Tool) -> bool {
        use Tool::*;
        match tool {
            Features => true,
            ImSend | CreateCase => self.channel == Channel::Desktop,
            Workspace | ArchiveMaterial => self.channel == Channel::Desktop || self.case.is_some(),
            CaseContext | CaseMaterial => self.case.is_some(),
        }
    }

    pub fn tools(self) -> Vec<Tool> {
        use Tool::*;
        [
            Features,
            ImSend,
            Workspace,
            CreateCase,
            CaseContext,
            CaseMaterial,
            ArchiveMaterial,
        ]
        .into_iter()
        .filter(|tool| self.permits(*tool))
        .collect()
    }

    /// Never rely on the tool list advertised by a client for authorization.
    pub fn authorize(self, name: &str, args: &Value) -> Result<Tool> {
        let tool: Tool =
            serde_json::from_value(Value::String(name.to_owned())).map_err(|_| invalid())?;
        let outside = self.channel == Channel::Remote
            && tool != Tool::Features
            && (args["area"] == "cases"
                || args
                    .get("case_id")
                    .is_some_and(|id| id.as_str() != self.case));
        if !self.permits(tool) || outside {
            return Err(err(if self.channel == Channel::Remote {
                "机器人仅能请求当前关联案件的资料"
            } else {
                "当前是独立对话，请先进入目标案件"
            }));
        }
        Ok(tool)
    }

    /// Only applies after a driver verifies the private owner's revocable grant.
    /// Filing is bound to the resolved target, never to a model-supplied title.
    pub fn owner_review(self, kind: &str, existing_case: Option<&str>) -> OwnerReview {
        if self.channel != Channel::Remote || self.case.is_none() {
            return OwnerReview::Desktop;
        }
        match kind {
            "provide" => OwnerReview::Read,
            "material" => OwnerReview::Material,
            "archive" => OwnerReview::Confirm,
            "filing" if self.case == existing_case => OwnerReview::Confirm,
            _ => OwnerReview::Desktop,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CASE: &str = "af46b9c9-2e64-45b8-b8ea-023798e70191";
    const OTHER: &str = "cf5362a0-3beb-405a-9cbe-a9f3c466a2ce";

    #[test]
    fn discovery_and_execution_share_the_same_policy() {
        let nil = Uuid::nil().to_string();
        for (channel, case, names) in [
            (Channel::Desktop, CASE, "features im_send workspace create_case case_context case_material archive_material"),
            (Channel::Desktop, &nil, "features im_send workspace create_case archive_material"),
            (Channel::Remote, CASE, "features workspace case_context case_material archive_material"),
            (Channel::Remote, &nil, "features"),
            (Channel::Remote, "malformed", "features"),
        ] {
            let scope = Scope::new(case, channel);
            assert_eq!(json!(scope.tools()), json!(names.split_whitespace().collect::<Vec<_>>()));
            for tool in "features im_send workspace create_case case_context case_material archive_material unknown".split_whitespace() {
                assert_eq!(scope.authorize(tool, &json!({})).is_ok(), names.split_whitespace().any(|name| name == tool));
            }
        }
    }

    #[test]
    fn remote_queries_and_approvals_are_limited_to_the_bound_case() {
        let scope = Scope::new(CASE, Channel::Remote);
        assert!(scope
            .authorize("workspace", &json!({"area":"cases"}))
            .is_err());
        assert!(scope
            .authorize("workspace", &json!({"area":"materials"}))
            .is_ok());
        for target in [json!(OTHER), Value::Null, json!(123)] {
            assert!(scope
                .authorize("archive_material", &json!({"case_id":target}))
                .is_err());
        }
        assert!(scope
            .authorize("archive_material", &json!({"case_id":CASE}))
            .is_ok());
        assert_eq!(scope.owner_review("provide", None), OwnerReview::Read);
        assert_eq!(scope.owner_review("material", None), OwnerReview::Material);
        assert_eq!(scope.owner_review("archive", None), OwnerReview::Confirm);
        assert_eq!(
            scope.owner_review("filing", Some(CASE)),
            OwnerReview::Confirm
        );
        assert_eq!(
            scope.owner_review("filing", Some(OTHER)),
            OwnerReview::Desktop
        );
        for action in ["filing", "delivery", "create_case", "delete", ""] {
            assert_eq!(scope.owner_review(action, None), OwnerReview::Desktop);
        }
        assert_eq!(
            Scope::new(CASE, Channel::Desktop).owner_review("provide", None),
            OwnerReview::Desktop
        );
        assert_eq!(
            Scope::new("", Channel::Remote).owner_review("archive", None),
            OwnerReview::Desktop
        );
    }
}
