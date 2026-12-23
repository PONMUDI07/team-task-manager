import { describe, it, expect } from "vitest";

import {
    validateTask,
    formatTask,
    completeTask,
    validatePriority,
    getDefaultPriority
} from "./taskUtils.js";

describe("Task Manager Tests", () => {

    it("should accept a valid task", () => {
        expect(validateTask("Complete assignment")).toBe(true);
    });

    it("should reject an empty task", () => {
        expect(validateTask("   ")).toBe(false);
    });

    it("should format a pending task", () => {
        expect(formatTask("Study Git", "High"))
            .toBe("Study Git - High Priority - Pending");
    });

    it("should mark a task as completed", () => {
        expect(completeTask("Study Git", "High"))
            .toBe("Study Git - High Priority - Completed");
    });

    it("should accept valid priorities", () => {
        expect(validatePriority("High")).toBe(true);
        expect(validatePriority("Medium")).toBe(true);
        expect(validatePriority("Low")).toBe(true);
    });

    it("should return Medium as default priority", () => {
        expect(getDefaultPriority()).toBe("Medium");
    });

});


