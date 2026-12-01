import { AppError } from "@khidi/shared";

/** Ownership comes from the allocated stock pool, including unmapped components. */
export function assertBundleSingleOwner(composed: boolean, components: readonly { ownerEntityId: string | null }[]) {
  if (!composed) return;
  const owner = components[0]?.ownerEntityId;
  if (!owner || components.some(component => component.ownerEntityId !== owner))
    throw new AppError("PRECONDITION_FAILED", "Bundle components must have one stock owner.");
}
