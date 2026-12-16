import { people as peopleApi, people_v1 } from "@googleapis/people";

import { CleanupContact } from "../../../interfaces/api";
import { OAuth2Client } from "../gapi";
import { Base64 } from "../types";
import { withGoogleRetry } from "../googleRetry";

/*
  The Google People API calls clean-up needs, behind a small interface so
  the merge and undo logic can be tested with a fake address book.
*/

export type Person = people_v1.Schema$Person;

/**
 * Fields a merge doesn't combine: a removed contact's entries are lost to the merged contact.
 * They are backed up and put back when an undo creates the contact again.
 */
export const extraFields = [
  "nicknames", "events", "relations", "userDefined", "imClients", "externalIds", "sipAddresses", "calendarUrls", "clientData", "genders", "locations", "occupations", "interests", "miscKeywords", "fileAses",
] as const;
/** Fields clean-up reads, merges, backs up and restores. */
export const personFields = `names,emailAddresses,phoneNumbers,photos,organizations,birthdays,addresses,urls,memberships,biographies,metadata,${extraFields.join(",")}`;
/** Fields a merge or an undo writes with updateContact. */
export const writableFields = ["names", "emailAddresses", "phoneNumbers", "organizations", "birthdays", "addresses", "urls", "memberships", "biographies"] as const;
/** What backups taken before notes were read hold (an undo must not clear notes it never saw). */
export const legacyWritableFields = writableFields.filter((f) => f !== "biographies");

/** A label: a contact group the user created. */
export interface Group {
  id: string;
  name: string;
}

/**
 * What updateContact needs besides the changed fields: the contact's etag
 * and its contact sources with their etags (Google refuses the update with
 * a 400 without them, and with failedPrecondition when they are stale).
 */
export function updateHeader(person: Person): Person {
  const sources = (person.metadata?.sources ?? []).filter((s) => s.type === "CONTACT").map(({ type, id, etag }) => ({ type, id, etag }));
  return { etag: person.etag, metadata: { sources } };
}

export interface ContactsApi {
  /** `onPage`: after each page, the contacts read so far and Google's total, when it gives one. */
  list(onPage?: (read: number, total?: number) => void): Promise<Person[]>;
  get(resourceName: string): Promise<Person>;
  update(resourceName: string, person: Person, fields: readonly string[]): Promise<Person>;
  create(person: Person): Promise<Person>;
  remove(resourceName: string): Promise<void>;
  /** Resolves with Google's address for the new photo, when it gives one. */
  setPhoto(resourceName: string, photo: Base64): Promise<string | undefined>;
  deletePhoto(resourceName: string): Promise<void>;
  /** The contact's own photo (not Google's default letter), or null. */
  photo(person: Person): Promise<Base64 | null>;
  /** The user's labels. */
  groups(): Promise<Group[]>;
  createGroup(name: string): Promise<Group>;
}

export function ownPhotoUrl(person: Person): string | undefined {
  return sized(person.photos?.find((p) => !p.default && p.url)?.url ?? undefined);
}

/** Google's address without a size serves about 100 px, blurred next to a source's photo and in the zoom (issue #104): ask for 400, or 0 for the original. */
export function sized(url: string | undefined, size = 400): string | undefined {
  if (!url || !/googleusercontent\.com\//.test(url)) return url;
  return /=s\d+(-c)?$/.test(url) ? url.replace(/=s\d+(-c)?$/, `=s${size}`) : /=[^/]*$/.test(url) ? url : `${url}=s${size}`;
}

function birthdayText(person: Person): string | undefined {
  const date = person.birthdays?.find((b) => b.date)?.date;
  if (!date?.month || !date.day) return person.birthdays?.find((b) => b.text)?.text ?? undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.year ? date.year : "-"}-${pad(date.month)}-${pad(date.day)}`;
}

/** Entries saved on the contact itself in a field the merge doesn't combine. */
function hasExtraData(person: Person): boolean {
  return extraFields.some((f) => (person[f] as { metadata?: { source?: { type?: string | null } | null } | null }[] | null | undefined)?.some((e) => !e.metadata?.source?.type || e.metadata.source.type === "CONTACT"));
}

export function toCleanupContact(person: Person): CleanupContact {
  const updatedAt = person.metadata?.sources?.map((s) => s.updateTime).filter((t): t is string => Boolean(t)).sort().pop();
  return {
    id: person.resourceName!,
    name: person.names?.find((n) => n.displayName)?.displayName ?? undefined,
    phones: (person.phoneNumbers ?? []).filter((p) => p.value).map((p) => ({ value: p.value!, type: p.formattedType ?? p.type ?? undefined })),
    emails: (person.emailAddresses ?? []).filter((e) => e.value).map((e) => ({ value: e.value!, type: e.formattedType ?? e.type ?? undefined })),
    company: person.organizations?.find((o) => o.name)?.name ?? undefined,
    birthday: birthdayText(person),
    addresses: (person.addresses ?? [])
      .map((a) => ({ value: a.formattedValue ?? [a.streetAddress, a.postalCode, a.city, a.country].filter(Boolean).join(", "), type: a.formattedType ?? a.type ?? undefined }))
      .filter((a) => a.value),
    hasPhoto: Boolean(ownPhotoUrl(person)),
    photoUrl: ownPhotoUrl(person),
    updatedAt,
    hasMoreData: hasExtraData(person) || undefined,
  };
}

export function peopleContactsApi(auth: OAuth2Client): ContactsApi {
  const client = peopleApi({ version: "v1", auth });
  const people = client.people;
  return {
    async list(onPage) {
      const all: Person[] = [];
      let pageToken: string | undefined;
      do {
        const res = await people.connections.list({ resourceName: "people/me", pageSize: 1000, personFields, pageToken });
        all.push(...(res.data.connections ?? []));
        onPage?.(all.length, res.data.totalPeople ?? res.data.totalItems ?? undefined);
        pageToken = res.data.nextPageToken ?? undefined;
      } while (pageToken);
      return all;
    },
    async get(resourceName) {
      return (await people.get({ resourceName, personFields })).data;
    },
    async update(resourceName, person, fields) {
      return (await people.updateContact({ resourceName, updatePersonFields: fields.join(","), personFields, requestBody: person })).data;
    },
    async create(person) {
      return (await people.createContact({ personFields, requestBody: person })).data;
    },
    async remove(resourceName) {
      await people.deleteContact({ resourceName });
    },
    async setPhoto(resourceName, photo) {
      const res = await withGoogleRetry(() => people.updateContactPhoto({ resourceName, requestBody: { photoBytes: photo, personFields: "photos" } }));
      return res.data.person ? ownPhotoUrl(res.data.person) : undefined;
    },
    async deletePhoto(resourceName) {
      await withGoogleRetry(() => people.deleteContactPhoto({ resourceName }));
    },
    async photo(person) {
      const url = ownPhotoUrl(person);
      if (!url) return null;
      // Full size rather than the list's thumbnail.
      const response = await fetch(sized(url, 0)!);
      if (!response.ok) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      return bytes.length ? bytes.toString("base64") : null;
    },
    async groups() {
      const groups: Group[] = [];
      let pageToken: string | undefined;
      do {
        const res = await client.contactGroups.list({ pageSize: 1000, groupFields: "name,groupType", pageToken });
        for (const g of res.data.contactGroups ?? []) if (g.groupType === "USER_CONTACT_GROUP" && g.resourceName && g.name) groups.push({ id: g.resourceName, name: g.name });
        pageToken = res.data.nextPageToken ?? undefined;
      } while (pageToken);
      return groups;
    },
    async createGroup(name) {
      const group = (await client.contactGroups.create({ requestBody: { contactGroup: { name } } })).data;
      return { id: group.resourceName!, name: group.name ?? name };
    },
  };
}
