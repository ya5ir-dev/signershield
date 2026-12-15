import { expect, test } from "vitest";
import { name } from "./index";

test("backend skeleton loads", () => {
  expect(name).toBe("signershield-backend");
});
