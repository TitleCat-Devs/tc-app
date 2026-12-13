import { ADD_TO_THREAD_PATH } from "@t3tools/shared/panther/addToThread";
import { createLucideIcon } from "lucide-react";

export const AddToThreadIcon = createLucideIcon("AddToThread", [
  ["path", { d: ADD_TO_THREAD_PATH, key: "add" }],
]);
