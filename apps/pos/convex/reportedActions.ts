import { reportingErrors } from "@arca-sdk/telemetry/convex";
import type { ObjectType, PropertyValidators } from "convex/values";
import { action, internalAction, type ActionCtx } from "./_generated/server";

type Definition<Args extends PropertyValidators, Result> = {
  args: Args;
  handler: (ctx: ActionCtx, args: ObjectType<Args>) => Promise<Result>;
};

export function reportedAction<Args extends PropertyValidators, Result>(
  name: string,
  { args, handler }: Definition<Args, Result>,
) {
  return action({ args, handler: reportingErrors("pos", name, handler) });
}

export function reportedInternalAction<Args extends PropertyValidators, Result>(
  name: string,
  { args, handler }: Definition<Args, Result>,
) {
  return internalAction({ args, handler: reportingErrors("pos", name, handler) });
}
