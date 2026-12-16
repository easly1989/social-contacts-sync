import bodyParser from "body-parser";
import { NextFunction, Request, Response } from "express";

// Apply all safe and Skip all (issue #118) send one item per contact: well past the default 100 kB for a big address book. Only those routes take more.
const defaults = bodyParser.json();
const bulk = bodyParser.json({ limit: "5mb" });

/** The JSON body parser: the default limit, and 5 MB on the bulk routes of Review. */
export function jsonBodies(prefix: string) {
  const bulkRoutes = ["link_many", "skip_many", "unskip"].map((route) => `${prefix}/profiles/${route}`);
  return (req: Request, res: Response, next: NextFunction) => (bulkRoutes.includes(req.path) ? bulk : defaults)(req, res, next);
}
