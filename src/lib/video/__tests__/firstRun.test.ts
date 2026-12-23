// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { dropNyxsCodeState } from "../firstRun";

beforeEach(() => localStorage.clear());

it("starts from Nyxs Code's copy without what would act by itself, and only the first time", () => {
  localStorage.setItem("nyxs.errorReports.pending", "[{}]");
  localStorage.setItem("nyxs.limitResume.v1::7", "{}");
  localStorage.setItem("nyxs.theme.v1::7", "dark");
  localStorage.setItem("optimicer.workspace.v1::7", "C:/work");
  dropNyxsCodeState();
  expect(localStorage.getItem("nyxs.errorReports.pending")).toBeNull();
  expect(localStorage.getItem("nyxs.limitResume.v1::7")).toBeNull();
  expect(localStorage.getItem("nyxs.theme.v1::7")).toBe("dark");
  expect(localStorage.getItem("optimicer.workspace.v1::7")).toBe("C:/work");
  // From here on they are this app's own.
  localStorage.setItem("nyxs.errorReports.pending", "[1]");
  dropNyxsCodeState();
  expect(localStorage.getItem("nyxs.errorReports.pending")).toBe("[1]");
});
