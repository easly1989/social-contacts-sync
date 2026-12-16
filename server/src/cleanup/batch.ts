import { CleanupContact, DuplicateGroup, MergeRequest } from "../../../interfaces/api";
import { MergeBackup } from "./merge";
import { normalizeName } from "./scan";

/*
  Merging many duplicate groups at once (issue #120). Each group is merged
  with the choices MergePanel.vue starts from: the kept contact's value for
  name, photo, company and birthday (else the first contact that has one),
  and the phones, emails and addresses of every contact combined.
*/

/** Every merge of one batch, saved as one history entry. */
export interface MergeBatchBackup {
  merges: MergeBackup[];
}

type Single = "name" | "photo" | "company" | "birthday";

const has: Record<Single, (c: CleanupContact) => boolean> = {
  name: (c) => Boolean(c.name),
  photo: (c) => c.hasPhoto,
  company: (c) => Boolean(c.company),
  birthday: (c) => Boolean(c.birthday),
};

/**
 * `photoRank`: the lower, the more the photo should stay (0 kept photo, 1 any, 2 a placeholder
 * uploaded by hand); the kept contact's photo wins a tie.
 */
export function defaultMergeRequest(group: DuplicateGroup, contacts: Record<string, CleanupContact>, keepId: string, photoRank: (id: string) => number = () => 1): MergeRequest {
  const people = group.contactIds.map((id) => contacts[id]).filter(Boolean);
  const pick = (field: Single) => (contacts[keepId] && has[field](contacts[keepId]) ? keepId : (people.find(has[field])?.id ?? keepId));
  const value = (field: Exclude<Single, "photo" | "name">) => (has[field](contacts[pick(field)]) ? pick(field) : null);
  const photoFrom = [keepId, ...group.contactIds.filter((id) => id !== keepId)].filter((id) => contacts[id]?.hasPhoto).sort((a, b) => photoRank(a) - photoRank(b))[0];
  const having = (list: "phones" | "emails" | "addresses") => people.filter((c) => c[list].length > 0).map((c) => c.id);
  return {
    groupId: group.id,
    keepId,
    name: pick("name"),
    photo: photoFrom ?? null,
    company: value("company"),
    birthday: value("birthday"),
    phones: having("phones"),
    emails: having("emails"),
    addresses: having("addresses"),
  };
}

/** Numbers (E.164) saved on more than one contact of the group. */
export function sharedNumbersOf(group: DuplicateGroup, contacts: Record<string, CleanupContact>): string[] {
  const count = new Map<string, number>();
  for (const id of group.contactIds)
    for (const e164 of new Set(contacts[id]?.phones.map((p) => p.e164).filter((e): e is string => Boolean(e)))) count.set(e164, (count.get(e164) ?? 0) + 1);
  return [...count].filter(([, n]) => n > 1).map(([e164]) => e164);
}

/**
 * Values a merge drops: other names, companies and birthdays than the
 * chosen one, the photos not chosen, and one for each removed contact with
 * nicknames, events or other entries the merge doesn't carry over. Lists,
 * notes, links and labels are combined, so nothing in them is lost.
 */
export function fieldsLost(group: DuplicateGroup, contacts: Record<string, CleanupContact>, request: MergeRequest): number {
  const people = group.contactIds.map((id) => contacts[id]).filter(Boolean);
  const text: Record<Exclude<Single, "photo">, (c: CleanupContact) => string> = {
    name: (c) => normalizeName(c.name),
    company: (c) => (c.company ?? "").trim().toLowerCase(),
    birthday: (c) => c.birthday ?? "",
  };
  let lost = 0;
  for (const field of Object.keys(text) as (keyof typeof text)[]) {
    const read = text[field];
    const chosen = request[field] ? read(contacts[request[field]!]) : "";
    lost += new Set(people.map(read).filter((v) => v && v !== chosen)).size;
  }
  const photos = people.filter((c) => c.hasPhoto).length;
  const more = people.filter((c) => c.id !== request.keepId && c.hasMoreData).length;
  return lost + Math.max(0, photos - (request.photo ? 1 : 0)) + more;
}
