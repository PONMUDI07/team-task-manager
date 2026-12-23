export function validateTask(task) {
    return task.trim() !== "";
}

export function formatTask(task, priority) {
    return `${task.trim()} - ${priority} Priority - Pending`;
}

export function completeTask(task, priority) {
    return `${task.trim()} - ${priority} Priority - Completed`;
}

export function validatePriority(priority) {
    return ["High", "Medium", "Low"].includes(priority);
}

export function getDefaultPriority() {
    return "Medium";
}