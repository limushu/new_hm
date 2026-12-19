use super::{
    normalized_resource_tags, Importance, ResourceMetadata, ResourceRef, ResourceResolver,
};
use crate::{Result, Store};
use rusqlite::{params, OptionalExtension};

impl Store {
    pub fn resource_metadata(&self) -> Result<Vec<ResourceMetadata>> {
        let values = self.connection.prepare("SELECT case_id,resource_kind,resource_id,importance,tags_json,properties_json FROM resource_metadata ORDER BY case_id,resource_kind,resource_id")?
            .query_map([], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        values
            .into_iter()
            .map(|(case_id, kind, id, importance, tags, properties)| {
                Ok(ResourceMetadata {
                    case_id,
                    resource: ResourceRef { kind, id },
                    importance: if importance == "important" {
                        Importance::Important
                    } else {
                        Importance::Normal
                    },
                    tags: serde_json::from_str(&tags)?,
                    properties: serde_json::from_str(&properties)?,
                })
            })
            .collect()
    }

    /// Change a single tag on live files without replacing their other annotations.
    pub fn change_material_tags(
        &self,
        case_id: &str,
        ids: &[String],
        tag: &str,
        remove: bool,
        resolver: &dyn ResourceResolver,
    ) -> Result<()> {
        if ids.is_empty() || ids.len() > 500 {
            return Err(super::invalid("resource_reference_invalid"));
        }
        let tag = normalized_resource_tags(&[tag.to_owned()])?
            .pop()
            .ok_or_else(|| super::invalid("resource_tags_invalid"))?;
        let key = tag.to_lowercase();
        let tx = self.connection.unchecked_transaction()?;
        // Validate the whole selection before writing. SQLite total_changes counts
        // rolled-back writes too, and the workspace uses it to notify sync observers.
        let mut seen = std::collections::HashSet::new();
        let mut updates = Vec::new();
        for id in ids {
            if !seen.insert(id) {
                continue;
            }
            let resource = ResourceRef {
                kind: "material".into(),
                id: id.clone(),
            };
            self.validate_case_resource(case_id, &resource, resolver)?;
            let current: String = tx
                .query_row(
                    "SELECT coalesce(r.tags_json, '[]') FROM materials m
                     LEFT JOIN resource_metadata r ON r.case_id=m.case_id
                         AND r.resource_kind='material' AND r.resource_id=m.id
                     WHERE m.case_id=?1 AND m.id=?2 AND m.kind='file' AND m.deleted_at IS NULL",
                    params![case_id, id],
                    |row| row.get(0),
                )
                .optional()?
                .ok_or_else(|| super::invalid("resource_reference_invalid"))?;
            let mut tags: Vec<String> = serde_json::from_str(&current)?;
            if remove {
                let before = tags.len();
                tags.retain(|value| value.to_lowercase() != key);
                if tags.len() == before {
                    continue;
                }
            } else {
                if tags.iter().any(|value| value.to_lowercase() == key) {
                    continue;
                }
                tags.push(tag.clone());
            }
            updates.push((
                id,
                serde_json::to_string(&normalized_resource_tags(&tags)?)?,
            ));
        }
        for (id, tags) in updates {
            tx.execute(
                "INSERT INTO resource_metadata(case_id,resource_kind,resource_id,tags_json)
                 VALUES(?1,'material',?2,?3)
                 ON CONFLICT(case_id,resource_kind,resource_id) DO UPDATE SET tags_json=excluded.tags_json",
                params![case_id, id, tags],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn save_resource_metadata(
        &self,
        input: ResourceMetadata,
        resolver: &dyn ResourceResolver,
    ) -> Result<()> {
        let tx = self.connection.unchecked_transaction()?;
        self.validate_case_resource(&input.case_id, &input.resource, resolver)?;
        let tags = normalized_resource_tags(&input.tags)?;
        let importance = match input.importance {
            Importance::Normal => "normal",
            Importance::Important => "important",
        };
        tx.execute("INSERT INTO resource_metadata(case_id,resource_kind,resource_id,importance,tags_json) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(case_id,resource_kind,resource_id) DO UPDATE SET importance=excluded.importance,tags_json=excluded.tags_json",
            params![input.case_id,input.resource.kind,input.resource.id,importance,serde_json::to_string(&tags)?])?;
        tx.commit()?;
        Ok(())
    }
}

impl Store {
    /// Atomically annotate a creation result and its node references. The resource bodies
    /// are already durable; callers may retry this idempotently without importing again.
    pub fn apply_object_properties(
        &self,
        input: super::ApplyObjectProperties,
        resolver: &dyn ResourceResolver,
    ) -> Result<()> {
        if input.resources.len() > 500 || input.nodes.len() > 30 {
            return Err(super::invalid("resource_reference_invalid"));
        }
        let tags = serde_json::to_string(&normalized_resource_tags(&input.tags)?)?;
        let importance = match input.importance {
            Importance::Normal => "normal",
            Importance::Important => "important",
        };
        let tx = self.connection.unchecked_transaction()?;
        self.active_case(&input.case_id)?;
        for node in &input.nodes {
            self.validate_case_resource(&input.case_id, node, resolver)?;
        }
        for resource in &input.resources {
            self.validate_case_resource(&input.case_id, resource, resolver)?;
            tx.execute("INSERT INTO resource_metadata(case_id,resource_kind,resource_id,importance,tags_json) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(case_id,resource_kind,resource_id) DO UPDATE SET importance=excluded.importance,tags_json=excluded.tags_json",params![input.case_id,resource.kind,resource.id,importance,tags])?;
            for node in &input.nodes {
                if node == resource {
                    return Err(super::invalid("resource_relation_invalid"));
                }
                tx.execute("INSERT OR IGNORE INTO resource_relations(id,case_id,source_kind,source_id,target_kind,target_id,kind,label) VALUES(?1,?2,?3,?4,?5,?6,'in_node','')",params![uuid::Uuid::new_v4().to_string(),input.case_id,resource.kind,resource.id,node.kind,node.id])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}
