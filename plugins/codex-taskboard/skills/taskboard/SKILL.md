---
name: taskboard
description: Manage project tasks with an editable logic chain, source-linked notes, and resumable checkpoints. Use when the user asks to open the Taskboard, design or revise task nodes, or resume a board task.
---

# Codex Taskboard

Call `taskboard_catalog` to discover the connected project, board URL and action schemas. Use `taskboard_run` with the action name and its input.

Before editing a task, call `get_task`. Read the objective, graph, revision and checkpoint. Add only the objects and relationships relevant to the current work. Keep hypotheses distinct from verified relationships. Each node can record its module, source, handling instructions and completion condition.

Use `patch_workflow` for incremental changes. In layered tasks, preserve the single entry and exit. Set an integer `layer` on middle nodes to arrange parallel branches, and use explicit edges for branches, cross-layer dependencies and feedback. Submit the observed revision. If a conflict occurs, reread the task and merge the requested changes onto the latest graph. Use `save_checkpoint` to record the current node, evidence and next step when work pauses or a session is about to compact.

Use `search_knowledge` for project rules and related evidence. Follow a source path to review its context when it affects a decision. Use `set_stage` to record progress. Move to review after the relevant verification passes and mark done when the user accepts the result.

For evidence-backed repair, search `search_certified_knowledge` before choosing edits. Use a matching rule with `run_repair_cycle` to check a workflow node, or apply relevant certified guidance to a live task with `patch_workflow`. Record actual project test output separately in `save_checkpoint`. Archive task-specific experience with `archive_task_experience`, including the circumstances, method and verification result. The project owner can review and certify the candidate for future tasks.
