import bodyParser from "body-parser";
import { NextFunction, Request, Response } from "express";

// Apply all safe and Skip all (issue #118) send one item per contact, and the Cleanup preview names every group it will merge: well past the default 100 kB for a big address book. Only those routes take more.
const defaults = bodyParser.json();
const bulk = bodyParser.json({ limit: "5mb" });

/** The JSON body parser: the default limit, and 5 MB on the bulk routes of Review and Cleanup. */
export function jsonBodies(prefix: string) {
  const bulkRoutes = ["profiles/link_many", "profiles/skip_many", "profiles/unskip", "cleanup/merge_batch"].map((route) => `${prefix}/${route}`);
  return (req: Request, res: Response, next: NextFunction) => (bulkRoutes.includes(req.path) ? bulk : defaults)(req, res, next);
}
