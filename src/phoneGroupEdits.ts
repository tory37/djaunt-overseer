import { GroupEdit } from "../host/src/protocol";
import { SessionGroup } from "./grouping";
import { GroupRef, Registry, UNGROUPED_REF, userGroupRef } from "./registry";
import { withUnorderedIdsFirst } from "./reorder";

function refOf(groupId: string | null): GroupRef {
  return groupId === null ? UNGROUPED_REF : userGroupRef(groupId);
}

function withFirst(firstIds: string[], ids: string[]): string[] {
  return [...firstIds, ...ids.filter((id) => !firstIds.includes(id))];
}

// Makes the groups what a phone made of them, in the order the phone did it. Every open window can do this, so it is safe to repeat.
export async function applyGroupEdits(registry: Registry, shownGroups: () => SessionGroup[], edits: GroupEdit[]): Promise<void> {
  const putFirst = (groupRefs: GroupRef[]): Promise<void> =>
    registry.setGroupOrder(withFirst(groupRefs, withUnorderedIdsFirst(registry.groupOrder(), shownGroups().map(({ ref }) => ref))));
  for (const edit of edits) {
    switch (edit.kind) {
      case "create":
        if (!registry.userGroups().some(({ id }) => id === edit.groupId)) {
          await registry.createGroup(edit.name, edit.groupId);
          await putFirst([userGroupRef(edit.groupId)]);
        }
        break;
      case "rename":
        await registry.renameGroup(edit.groupId, edit.name);
        break;
      case "delete":
        await registry.deleteGroup(edit.groupId);
        break;
      case "move": {
        const targetRef = refOf(edit.groupId);
        await registry.assign([edit.sessionId], targetRef);
        // The others too: a row without a saved place would go above the moved one.
        const shownIds = shownGroups().find(({ ref }) => ref === targetRef)?.sessions.map(({ sessionId }) => sessionId) ?? [];
        await registry.setSessionOrder(withFirst(withFirst([edit.sessionId], shownIds), registry.sessionOrder()));
        break;
      }
      case "order":
        await putFirst(edit.groupIds.map(refOf));
        break;
    }
  }
}
