import { MergeRequest } from "../../../interfaces/api";
import { getKeptPhotos, setKeptPhoto } from "../contacts/keptPhotos";
import { clearPlaceholder, getPlaceholders, markPlaceholder } from "../contacts/placeholders";
import { getPins, setPin } from "../contacts/photoPins";
import { MergeBackup, PhotoMarks } from "./merge";
import { ContactsApi, ownPhotoUrl } from "./people";

/*
  A merge moves a photo from one contact to another and deletes contacts, so
  the marks that protect photos (kept flag, pin, placeholder) must follow:
  the contact that gets the photo gets its marks, deleted contacts leave none,
  and an undo puts them back on the contacts it creates again, which have new IDs.
*/

/** The marks of each contact, to save in the backup before a merge. */
export function photoMarksOf(sessionId: string, ids: string[]): Record<string, PhotoMarks> {
  const kept = getKeptPhotos(sessionId);
  const pins = getPins(sessionId);
  const placeholders = getPlaceholders(sessionId);
  return Object.fromEntries(ids.map((id) => [id, { kept: kept.has(id), pin: pins[id], placeholder: placeholders[id] }]));
}

/** After a merge: the kept contact takes the marks of the photo's owner, and deleted contacts lose theirs. */
export function carryPhotoMarks(sessionId: string, request: MergeRequest, backup: MergeBackup, keptPhotoUrl: string | undefined): void {
  const from = request.photo;
  if (from && from !== request.keepId && backup.steps.photo) {
    const marks = backup.marks?.[from];
    setKeptPhoto(sessionId, request.keepId, marks?.kept ?? false);
    setPin(sessionId, request.keepId, marks?.pin);
    if (marks?.placeholder) markPlaceholder(sessionId, request.keepId, keptPhotoUrl);
    else clearPlaceholder(sessionId, request.keepId);
  }
  for (const id of backup.steps.deleted) {
    clearPlaceholder(sessionId, id);
    setKeptPhoto(sessionId, id, false);
    setPin(sessionId, id, undefined);
  }
}

/** After an undo: the marks are back on the kept contact and on the contacts that were created again. */
export async function restorePhotoMarks(api: ContactsApi, sessionId: string, backup: MergeBackup): Promise<void> {
  const put = async (id: string, marks: PhotoMarks | undefined) => {
    if (!marks) return;
    setKeptPhoto(sessionId, id, marks.kept);
    setPin(sessionId, id, marks.pin);
    if (marks.placeholder) markPlaceholder(sessionId, id, ownPhotoUrl(await api.get(id)));
    else clearPlaceholder(sessionId, id);
  };
  await put(backup.keptId, backup.marks?.[backup.keptId]);
  for (const [oldId, newId] of Object.entries(backup.restored ?? {})) await put(newId, backup.marks?.[oldId]);
}
