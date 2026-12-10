use std::collections::{HashMap, HashSet};

use crate::models::ProjectData;

/// Maximum number of projects that can be open simultaneously.
const MAX_PROJECTS: usize = 24;

/// In-memory project manager — supports multiple open projects.
#[derive(Default)]
pub struct ProjectManager {
    projects: HashMap<String, ProjectData>,
    /// Insertion order tracking for deterministic project listing (newest at end).
    ordered_ids: Vec<String>,
    active: Option<String>,
    /// Set of project IDs that have unsaved modifications.
    dirty_projects: HashSet<String>,
    revisions: HashMap<String, u64>,
    next_revision: u64,
    template_revisions: HashMap<String, u64>,
    next_template_revision: u64,
}

impl ProjectManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Evict the oldest non-active, non-dirty project to stay under the limit.
    /// Returns false when at capacity with no evictable candidate — dirty
    /// projects are never evicted, so their unsaved changes can't be lost.
    fn evict_one(&mut self) -> bool {
        if self.projects.len() < MAX_PROJECTS {
            return true;
        }
        let idx = self.ordered_ids.iter().position(|k| {
            Some(k.as_str()) != self.active.as_deref() && !self.dirty_projects.contains(k)
        });
        if let Some(i) = idx {
            let id = self.ordered_ids.remove(i);
            self.projects.remove(&id);
            self.revisions.remove(&id);
            self.template_revisions.remove(&id);
        }
        self.projects.len() < MAX_PROJECTS
    }

    pub fn load(&mut self, id: &str, mut project: ProjectData) -> Result<(), String> {
        crate::file_io::color::ensure_automatic_feature_colors(&mut project.features);
        crate::models::ensure_unique_feature_ids(&mut project.features);
        // Only evict when adding a genuinely new entry
        if !self.projects.contains_key(id) {
            if !self.evict_one() {
                return Err(format!(
                    "project limit ({MAX_PROJECTS}) reached and every other open project has unsaved changes; save or close one before loading {id}"
                ));
            }
            self.ordered_ids.push(id.to_string());
        }
        self.projects.insert(id.to_string(), project);
        self.bump_revision(id);
        let template_revision = self.bump_template_revision(id);
        if let Some(project) = self.projects.get_mut(id) {
            project.derived.template_revision = template_revision;
        }
        self.active = Some(id.to_string());
        Ok(())
    }

    pub fn open_project(&mut self, id: String, mut project: ProjectData) -> Result<(), String> {
        crate::file_io::color::ensure_automatic_feature_colors(&mut project.features);
        crate::models::ensure_unique_feature_ids(&mut project.features);
        // Only evict when adding a genuinely new entry
        if !self.projects.contains_key(&id) {
            if !self.evict_one() {
                return Err(format!(
                    "project limit ({MAX_PROJECTS}) reached and every other open project has unsaved changes; save or close one before loading {id}"
                ));
            }
            self.ordered_ids.push(id.clone());
        }
        self.projects.insert(id.clone(), project);
        self.bump_revision(&id);
        let template_revision = self.bump_template_revision(&id);
        if let Some(project) = self.projects.get_mut(&id) {
            project.derived.template_revision = template_revision;
        }
        self.active = Some(id);
        Ok(())
    }

    pub fn get_project(&self) -> Option<&ProjectData> {
        self.active.as_ref().and_then(|id| self.projects.get(id))
    }

    pub fn get_project_by_id(&self, id: &str) -> Option<&ProjectData> {
        self.projects.get(id)
    }

    pub fn get_project_mut(&mut self) -> Option<&mut ProjectData> {
        self.active
            .as_ref()
            .and_then(|id| self.projects.get_mut(id))
    }

    /// Get a mutable reference to any open project by its ID.
    pub fn get_project_mut_by_id(&mut self, id: &str) -> Option<&mut ProjectData> {
        self.projects.get_mut(id)
    }

    pub fn active_id(&self) -> Option<&str> {
        self.active.as_deref()
    }

    pub fn list_projects(&self) -> Vec<serde_json::Value> {
        self.ordered_ids
            .iter()
            .filter_map(|id| {
                self.projects.get(id).map(|p| {
                    // In-memory projects (virtual ids `untitled-{millis}` for new
                    // sequences, `snapshot-{millis}` for opened SnapGene history
                    // snapshots) have no file path to display — show their name
                    // instead (the snapshot's original node name).
                    let name = if (id.starts_with("untitled-") || id.starts_with("snapshot-"))
                        && !p.name.is_empty()
                    {
                        p.name.as_str()
                    } else {
                        id.as_str()
                    };
                    serde_json::json!({
                        "id": id,
                        "name": name,
                        "length": p.length,
                        "topology": p.topology,
                        "moleculeType": p.molecule_type,
                        "projectKind": p.project_kind,
                        "dirty": self.dirty_projects.contains(id.as_str()),
                        "revision": self.revision(id),
                    })
                })
            })
            .collect()
    }

    pub fn activate_project(&mut self, id: &str) -> bool {
        if self.projects.contains_key(id) {
            self.active = Some(id.to_string());
            true
        } else {
            false
        }
    }

    pub fn bump_revision(&mut self, id: &str) -> u64 {
        self.next_revision += 1;
        let revision = self.next_revision;
        self.revisions.insert(id.to_string(), revision);
        revision
    }

    pub fn revision(&self, id: &str) -> u64 {
        self.revisions.get(id).copied().unwrap_or(0)
    }

    pub fn bump_template_revision(&mut self, id: &str) -> u64 {
        self.next_template_revision += 1;
        let revision = self.next_template_revision;
        self.template_revisions.insert(id.to_string(), revision);
        if let Some(project) = self.projects.get_mut(id) {
            project.derived.template_revision = 0;
        }
        revision
    }

    pub fn template_revision(&self, id: &str) -> u64 {
        self.template_revisions.get(id).copied().unwrap_or(0)
    }

    pub fn derived_is_current(&self, id: &str) -> bool {
        let revision = self.template_revision(id);
        revision > 0
            && self
                .projects
                .get(id)
                .is_some_and(|project| project.derived.template_revision == revision)
    }

    /// Mark a loaded project as having unsaved changes. A late async mutation
    /// whose project has already closed must not leave a dirty marker that
    /// blocks reopening the same id.
    pub fn mark_dirty(&mut self, id: &str) {
        if self.projects.contains_key(id) {
            self.dirty_projects.insert(id.to_string());
            self.bump_revision(id);
        }
    }

    pub fn restore_dirty(&mut self, id: &str) {
        if self.projects.contains_key(id) {
            self.dirty_projects.insert(id.to_string());
        }
    }

    /// Mark a project as clean (saved to disk).
    pub fn mark_clean(&mut self, id: &str) {
        self.dirty_projects.remove(id);
    }

    /// Check whether a project has unsaved changes.
    pub fn is_dirty(&self, id: &str) -> bool {
        self.dirty_projects.contains(id)
    }

    /// Rename a project's ID (e.g. after Save As to a new file path).
    /// Returns false if old_id doesn't exist or new_id already exists.
    pub fn rename_id(&mut self, old_id: &str, new_id: &str) -> bool {
        if !self.projects.contains_key(old_id) || self.projects.contains_key(new_id) {
            return false;
        }
        let project = self.projects.remove(old_id).unwrap();
        self.projects.insert(new_id.to_string(), project);
        if let Some(pos) = self.ordered_ids.iter().position(|i| i == old_id) {
            self.ordered_ids[pos] = new_id.to_string();
        }
        if self.active.as_deref() == Some(old_id) {
            self.active = Some(new_id.to_string());
        }
        if self.dirty_projects.remove(old_id) {
            self.dirty_projects.insert(new_id.to_string());
        }
        if let Some(revision) = self.revisions.remove(old_id) {
            self.revisions.insert(new_id.to_string(), revision);
        }
        if let Some(revision) = self.template_revisions.remove(old_id) {
            self.template_revisions.insert(new_id.to_string(), revision);
        }
        true
    }

    /// Return the ordered list of all project IDs.
    pub fn all_project_ids(&self) -> Vec<String> {
        self.ordered_ids.clone()
    }

    pub fn close_project(&mut self, id: &str) -> bool {
        let existed = self.projects.remove(id).is_some();
        self.ordered_ids.retain(|i| i != id);
        self.dirty_projects.remove(id);
        self.revisions.remove(id);
        self.template_revisions.remove(id);
        if self.active.as_deref() == Some(id) {
            self.active = self.ordered_ids.first().cloned();
        }
        existed
    }

    /// Align `seq` against project `id`'s sequence and store the result.
    /// Returns the stored alignment, or None if there is no significant match.
    pub fn add_alignment(
        &mut self,
        id: &str,
        name: &str,
        seq: &str,
        algorithm: crate::align::AlignAlgorithm,
    ) -> Option<crate::models::Alignment> {
        let p = self.projects.get(id)?;
        let circular = p.topology == "circular";
        let mut aln = crate::align::align_query_with(&p.sequence, seq, circular, algorithm)?;
        aln.name = name.to_string();
        aln.id = crate::align::next_alignment_id(&p.alignments);
        let p = self.projects.get_mut(id)?;
        p.alignments.push(aln.clone());
        self.mark_dirty(id);
        Some(aln)
    }

    /// Remove an alignment by its id. Returns true if one was removed.
    pub fn remove_alignment(&mut self, id: &str, alignment_id: &str) -> bool {
        if let Some(p) = self.projects.get_mut(id) {
            let before = p.alignments.len();
            p.alignments.retain(|a| a.id != alignment_id);
            if p.alignments.len() != before {
                self.mark_dirty(id);
                return true;
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proj(name: &str) -> ProjectData {
        ProjectData {
            name: name.into(),
            ..Default::default()
        }
    }

    #[test]
    fn eviction_skips_dirty_projects() {
        let mut pm = ProjectManager::new();
        for i in 0..MAX_PROJECTS {
            let id = format!("p{i}");
            pm.load(&id, proj(&id)).unwrap();
        }
        // Active is p23; mark p0 dirty → p1 becomes the oldest evictable.
        pm.mark_dirty("p0");
        pm.load("p24", proj("p24")).unwrap();
        assert!(
            pm.get_project_by_id("p0").is_some(),
            "dirty project must survive eviction"
        );
        assert!(
            pm.get_project_by_id("p1").is_none(),
            "oldest clean project evicted"
        );
    }

    #[test]
    fn load_errors_when_no_evictable_project() {
        let mut pm = ProjectManager::new();
        for i in 0..MAX_PROJECTS {
            let id = format!("p{i}");
            pm.load(&id, proj(&id)).unwrap();
        }
        // Every project except the active one (p23) is dirty.
        for i in 0..MAX_PROJECTS - 1 {
            pm.mark_dirty(&format!("p{i}"));
        }
        let err = pm.load("p25", proj("p25")).unwrap_err();
        assert!(err.contains("unsaved changes"), "{err}");
        assert!(pm.get_project_by_id("p25").is_none());
    }

    #[test]
    fn list_projects_shows_entered_name_for_unsaved_projects() {
        let mut pm = ProjectManager::new();
        pm.load("untitled-123", proj("My Plasmid")).unwrap();
        pm.load("/tmp/foo.gbk", proj("FooLocus")).unwrap();
        pm.load("snapshot-456", proj("Vector.dna")).unwrap();
        let list = pm.list_projects();
        assert_eq!(list[0]["name"], "My Plasmid");
        // File-backed projects still display their path (frontend takes the basename).
        assert_eq!(list[1]["name"], "/tmp/foo.gbk");
        // Opened SnapGene history snapshots display the snapshot's node name.
        assert_eq!(list[2]["name"], "Vector.dna");
    }

    #[test]
    fn dirty_markers_do_not_outlive_a_missing_project() {
        let mut pm = ProjectManager::new();
        pm.load("p", proj("p")).unwrap();
        pm.close_project("p");

        pm.mark_dirty("p");
        pm.restore_dirty("p");
        assert!(!pm.is_dirty("p"));
        assert_eq!(pm.revision("p"), 0);

        pm.load("p", proj("reopened")).unwrap();
        assert!(!pm.is_dirty("p"));
        assert_eq!(pm.get_project_by_id("p").unwrap().name, "reopened");
    }

    #[test]
    fn removing_alignment_marks_dirty_and_bumps_revision() {
        let mut pm = ProjectManager::new();
        pm.load(
            "p",
            ProjectData {
                alignments: vec![crate::models::Alignment {
                    id: "read-1".to_string(),
                    ..Default::default()
                }],
                ..proj("p")
            },
        )
        .unwrap();
        let before = pm.revision("p");

        assert!(pm.remove_alignment("p", "read-1"));
        assert!(pm.is_dirty("p"));
        assert!(pm.revision("p") > before);
        assert!(!pm.remove_alignment("p", "missing"));
        assert!(pm.get_project_by_id("p").unwrap().alignments.is_empty());
    }
}

#[cfg(test)]
mod derived_cache_tests {
    use super::*;

    #[test]
    fn derived_cache_tracks_template_revision_independently() {
        let mut pm = ProjectManager::new();
        pm.load("p", ProjectData::default()).unwrap();
        assert!(pm.derived_is_current("p"));

        let revision = pm.bump_template_revision("p");
        assert!(!pm.derived_is_current("p"));
        pm.get_project_mut_by_id("p")
            .unwrap()
            .derived
            .template_revision = revision;
        assert!(pm.derived_is_current("p"));
    }
}
