use adroit_delegation::timeline::Timeline;
use adroit_protocol::timeline::{Entry, Status};
use serde_json::json;

fn entry(at: u64, ops: serde_json::Value) -> Entry {
    serde_json::from_value(json!({"at_ms":at,"ops":ops})).unwrap()
}

#[test]
fn a_plan_keeps_its_tree_order_and_weighted_progress_across_replay() {
    let entries = [
        entry(
            10,
            json!([
                {"op":"add","id":"goal","title":"Ship the change"},
                {"op":"add","id":"code","parent":"goal","title":"Implement","weight":3,"status":"completed"},
                {"op":"add","id":"review","parent":"goal","title":"Review","weight":1,"status":"in_progress","note":"Waiting for review"}
            ]),
        ),
        entry(
            20,
            json!([{"op":"update","id":"review","description":"Check the lifecycle"}]),
        ),
    ];
    let timeline = Timeline::replay(&entries);
    let trees = timeline.trees();
    assert_eq!(trees.len(), 1);
    assert_eq!(trees[0].task.id, "goal");
    assert_eq!(trees[0].status, Status::InProgress);
    assert_eq!(trees[0].progress.completed, 0.75);
    assert_eq!(trees[0].progress.in_progress, 0.25);
    assert_eq!(
        trees[0].children[1].task.note.as_deref(),
        Some("Waiting for review")
    );
    assert_eq!(
        trees[0].children[1].task.description.as_deref(),
        Some("Check the lifecycle")
    );
}

#[test]
fn invalid_operations_are_reported_in_order_without_discarding_valid_neighbors() {
    let mut timeline = Timeline::default();
    let refused = timeline.apply(&entry(
        10,
        json!([
            {"op":"add","id":"orphan","parent":"missing","title":"Orphan"},
            {"op":"add","id":"goal","title":"Goal"},
            {"op":"add","id":"goal","title":"Duplicate"},
            {"op":"update","id":"goal","status":"blocked","note":"Need credentials"},
            {"op":"update","id":"missing","status":"completed"}
        ]),
    ));
    assert_eq!(refused.len(), 3);
    assert!(refused[0].contains("orphan"));
    assert!(refused[1].contains("goal"));
    assert!(refused[2].contains("missing"));
    let trees = timeline.trees();
    assert_eq!(trees[0].task.title, "Goal");
    assert_eq!(trees[0].status, Status::Blocked);
    assert_eq!(trees[0].task.note.as_deref(), Some("Need credentials"));
}

#[test]
fn removing_a_task_removes_its_descendants_and_leaves_other_goals() {
    let mut timeline = Timeline::replay(&[entry(
        10,
        json!([
            {"op":"add","id":"first","title":"First"},
            {"op":"add","id":"step","parent":"first","title":"Step"},
            {"op":"add","id":"nested","parent":"step","title":"Nested"},
            {"op":"add","id":"second","title":"Second"}
        ]),
    )]);
    assert!(
        timeline
            .apply(&entry(20, json!([{"op":"remove","id":"step"}])))
            .is_empty()
    );
    let trees = timeline.trees();
    assert_eq!(trees.len(), 2);
    assert!(trees[0].children.is_empty());
    assert_eq!(trees[1].task.id, "second");
    assert!(
        !timeline
            .apply(&entry(
                30,
                json!([{"op":"update","id":"nested","status":"completed"}])
            ))
            .is_empty()
    );
}

#[test]
fn a_completed_task_counts_whole_and_large_finite_weights_do_not_overflow() {
    let mut timeline = Timeline::replay(&[entry(
        10,
        json!([
            {"op":"add","id":"goal","title":"Goal"},
            {"op":"add","id":"a","parent":"goal","title":"A","weight":1e308,"status":"completed"},
            {"op":"add","id":"b","parent":"goal","title":"B","weight":1e308}
        ]),
    )]);
    assert_eq!(timeline.trees()[0].progress.completed, 0.5);
    timeline.apply(&entry(
        20,
        json!([{"op":"update","id":"goal","status":"completed"}]),
    ));
    assert_eq!(timeline.trees()[0].progress.completed, 1.0);
    assert_eq!(timeline.trees()[0].status, Status::Completed);
    let before = timeline.trees();
    assert_eq!(
        timeline
            .apply(&entry(
                30,
                json!([
                    {"op":"update","id":"a","weight":0},
                    {"op":"update","id":"b","weight":-1}
                ])
            ))
            .len(),
        2
    );
    assert_eq!(timeline.trees(), before);
}

#[test]
fn every_accepted_tree_can_be_read_with_the_protocols_normal_json_recursion_limit() {
    let mut timeline = Timeline::default();
    let mut parent = None;
    for index in 0..256 {
        let id = format!("task-{index}");
        let refused = timeline.apply(&entry(
            index,
            json!([{
                "op":"add","id":id,"parent":parent,"title":"A nested step"
            }]),
        ));
        if !refused.is_empty() {
            break;
        }
        parent = Some(id);
    }
    let reply = serde_json::to_vec(&json!({"op":"timeline","trees":timeline.trees()})).unwrap();
    serde_json::from_slice::<serde_json::Value>(&reply)
        .expect("every accepted tree is readable on the public stream");
}

#[test]
fn revisions_keep_before_and_after_shares_and_a_completed_parent_overrides_its_steps() {
    let mut timeline = Timeline::replay(&[entry(
        10,
        json!([
            {"op":"add","id":"goal","title":"Goal"},
            {"op":"add","id":"step","parent":"goal","title":"Step"}
        ]),
    )]);
    timeline.apply(&entry(
        20,
        json!([{"op":"update","id":"step","status":"completed","note":"Verified"}]),
    ));
    let trees = timeline.trees();
    assert_eq!(trees[0].leaves, 1);
    assert_eq!(trees[0].leaves_done, 1);
    assert_eq!(trees[0].ended_ms, Some(20));
    let revision = trees[0].children[0].history.last().unwrap();
    assert_eq!((revision.before, revision.after), (0.0, 1.0));
    assert_eq!(revision.from, Some(Status::Pending));
    assert_eq!(revision.note.as_deref(), Some("Verified"));
    timeline.apply(&entry(30, json!([{"op":"update","id":"goal","status":"completed"},{"op":"update","id":"step","status":"blocked"}])));
    assert_eq!(timeline.trees()[0].status, Status::Completed);
    assert_eq!(timeline.trees()[0].progress.completed, 1.0);
}

#[test]
fn completion_time_stays_frozen_when_notes_titles_or_weights_are_edited_after_finishing() {
    let mut timeline = Timeline::replay(&[
        entry(
            10,
            json!([
                {"op":"add","id":"goal","title":"Goal"},
                {"op":"add","id":"step","parent":"goal","title":"Step"}
            ]),
        ),
        entry(
            20,
            json!([{"op":"update","id":"step","status":"completed"}]),
        ),
    ]);
    timeline.apply(&entry(50, json!([{"op":"update","id":"step","title":"Verified step","weight":2,"note":"Result written later"}])));
    let trees = timeline.trees();
    assert_eq!(trees[0].ended_ms, Some(20));
    assert_eq!(trees[0].children[0].ended_ms, Some(20));
    assert_eq!(trees[0].children[0].history.last().unwrap().at_ms, 50);
}

#[test]
fn deleting_the_last_unfinished_step_completes_the_goal_at_the_deletion_not_an_old_revision() {
    let mut timeline = Timeline::replay(&[entry(
        10,
        json!([
            {"op":"add","id":"goal","title":"Goal"},
            {"op":"add","id":"done","parent":"goal","title":"Done","status":"completed"},
            {"op":"add","id":"waiting","parent":"goal","title":"Waiting"}
        ]),
    )]);
    timeline.apply(&entry(50, json!([{"op":"remove","id":"waiting"}])));
    assert_eq!(timeline.trees()[0].ended_ms, Some(50));
}

#[test]
fn reopening_a_step_clears_completion_and_finishing_again_records_the_new_transition() {
    let timeline = Timeline::replay(&[
        entry(
            10,
            json!([{"op":"add","id":"goal","title":"Goal"},{"op":"add","id":"step","parent":"goal","title":"Step"}]),
        ),
        entry(
            20,
            json!([{"op":"update","id":"step","status":"completed"}]),
        ),
        entry(
            30,
            json!([{"op":"update","id":"step","status":"in_progress"}]),
        ),
    ]);
    assert_eq!(timeline.trees()[0].ended_ms, None);
    let mut timeline = timeline;
    timeline.apply(&entry(
        40,
        json!([{"op":"update","id":"step","status":"completed"}]),
    ));
    timeline.apply(&entry(
        60,
        json!([{"op":"update","id":"goal","note":"Final summary"}]),
    ));
    assert_eq!(timeline.trees()[0].ended_ms, Some(40));
}

#[test]
fn a_plan_is_finished_once_every_goal_is() {
    let mut timeline = Timeline::default();
    assert!(timeline.is_finished());
    for (ops, finished) in [
        (
            json!([
                {"op":"add","id":"goal","title":"Goal"},
                {"op":"add","id":"step","parent":"goal","title":"Step"},
                {"op":"add","id":"other","title":"Other","status":"completed"}
            ]),
            false,
        ),
        (
            json!([{"op":"update","id":"step","status":"blocked"}]),
            false,
        ),
        (
            json!([{"op":"update","id":"step","status":"completed"}]),
            true,
        ),
        (json!([{"op":"add","id":"more","title":"More"}]), false),
        (json!([{"op":"remove","id":"more"}]), true),
    ] {
        assert!(timeline.apply(&entry(1, ops.clone())).is_empty());
        assert_eq!(timeline.is_finished(), finished, "{ops}");
    }
}
