import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import multer from "multer";
import { HttpError } from "./auth.js";

export const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR ?? "uploads");
mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
};
export const MAX_BYTES = 8 * 1024 * 1024;

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (_req, file, cb) => cb(null, `${Date.now()}-${randomBytes(12).toString("hex")}${ALLOWED[file.mimetype]}`),
});
const fileFilter: multer.Options["fileFilter"] = (_req, file, cb) => {
  if (ALLOWED[file.mimetype]) cb(null, true);
  else cb(new HttpError(400, "Format non accepté : images JPEG, PNG, WebP ou PDF uniquement."));
};

/** Nom de fichier aléatoire (jamais le nom d'origine) + filtrage du type. */
export const upload = multer({ storage, limits: { fileSize: MAX_BYTES, files: 1 }, fileFilter });

/** Jusqu'à 6 fichiers par requête (pièces jointes d'un échange, justificatifs + document). */
export const uploadPlusieurs = multer({ storage, limits: { fileSize: MAX_BYTES, files: 6 }, fileFilter });

export const SAFE_NAME = /^\d+-[a-f0-9]{24}\.(jpg|png|webp|pdf)$/;
