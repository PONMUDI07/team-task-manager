# Team Task Manager - Team Workspace and Project Board

A beginner-friendly project demonstrating Git workflow, branching and pull requests.

## Features
- Add tasks
- Mark tasks as completed
- Set task priority: High, Medium, or Low

## Git Workflow
This project demonstrates feature branches, pull requests, and merging into the protected main branch.

## Intentional Merge Conflict and Resolution

A merge conflict was intentionally created in README.md using two branches:

- conflict/update-heading-a changed the heading to Team Workspace.
- conflict/update-heading-b changed the heading to Project Board.

Branch A was merged into main first. When origin/main was merged into Branch B, Git detected conflicting changes to the same heading.

### Resolution Steps
1. Switched to conflict/update-heading-b.
2. Ran git fetch origin.
3. Ran git merge origin/main.
4. Git identified a conflict in README.md.
5. Manually combined both headings and removed the conflict markers.
6. Staged the resolved file using git add README.md.
7. Committed the resolution.
8. Pushed the updated branch to GitHub.

## Conclusion
This exercise demonstrates how Git identifies merge conflicts and how developers resolve them before merging changes.