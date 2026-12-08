import { HttpError } from "./auth.js";
import type { Role } from "@prisma/client";

interface ParseLoginResponse {
  objectId: string;
  username: string;
  sessionToken?: string;
  [key: string]: unknown;
}

export interface ParseObject {
  objectId: string;
  [key: string]: unknown;
}

const ROLES = ["ADMIN", "COOPERATIVE", "AGENT", "PROPRIETAIRE", "ORGANISATION", "PARTENAIRE"] as const;
type ParseRole = (typeof ROLES)[number];
const USER_CLASS = "_User" as const;
const ROLE_CLASS = "_Role" as const;

export interface ParseSessionUser {
  id: string;
  username: string;
  role: Role;
  displayName: string;
  cooperativeId: string | null;
  cooperativeName: string | null;
  organisationId: string | null;
  organisationNom: string | null;
  organisationType: string | null;
  partenaireId: string | null;
  partenaireNom: string | null;
  mustChangePassword: boolean;
  sessionHeures?: number;
}

function parseConfig() {
  // Les tests d'intégration utilisent la base locale et leurs mots de passe de démo.
  if (process.env.NODE_ENV === "test" || process.env.VITEST) return null;
  const appId = process.env.PARSE_APP_ID;
  const restKey = process.env.PARSE_API_KEY_REST;
  const baseUrl = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;

  const masterKey = process.env.PARSE_MASTER_KEY;
  if (!appId || !restKey || !baseUrl) return null;
  const normalizedUrl = baseUrl.replace(/\/$/, "");
  return { appId, restKey, masterKey, baseUrl: normalizedUrl.endsWith("/parse") ? normalizedUrl : `${normalizedUrl}/parse` };
}

export function isParseAuthConfigured() {
  return parseConfig() !== null;
}

/** Vérifie les identifiants auprès de Parse Server sans exposer la clé maître. */
export async function loginWithParse(username: string, password: string) {
  const config = parseConfig();
  if (!config) throw new Error("La configuration Parse Server est incomplète.");

  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/login?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`, {
      headers: {
        "X-Parse-Application-Id": config.appId,
        "X-Parse-REST-API-Key": config.restKey,
      },
    });
  } catch {
    throw new HttpError(503, "Le service d'authentification est temporairement indisponible.");
  }

  const body = (await response.json().catch(() => ({}))) as { error?: string } & Partial<ParseLoginResponse>;
  if (!response.ok) {
    if (typeof body.error === "string" && /disabled by admin/i.test(body.error)) {
      throw new HttpError(403, "Ce compte est désactivé dans Parse. Un administrateur doit le réactiver.");
    }
    if (response.status === 400 || response.status === 401) {
      throw new HttpError(401, "Identifiant ou mot de passe incorrect.");
    }
    throw new HttpError(502, body.error ?? "Le service d'authentification a retourné une erreur.");
  }
  const role = await resolveRole(config, body as ParseLoginResponse)
    ?? (typeof body.partenaireId === "string" && body.partenaireId ? "PARTENAIRE" : null)
    ?? (typeof body.cooperativeId === "string" && body.cooperativeId ? "COOPERATIVE" : null)
    ?? (typeof body.organisationId === "string" && body.organisationId ? "ORGANISATION" : null);
  if (typeof body.objectId !== "string" || typeof body.username !== "string" || !role) {
    throw new HttpError(403, "Le compte Parse ne possède pas un profil CPP-Transport valide.");
  }

  const cooperativeId = await resolveCooperativeId(config, body.objectId, typeof body.cooperativeId === "string" ? body.cooperativeId : null);
  return {
    id: body.objectId,
    username: body.username,
    role: role as Role,
    // Parse utilise `fullName` dans _User ; l'application conserve `displayName`
    // dans sa réponse interne pour rester compatible avec l'interface web.
    displayName: typeof body.fullName === "string"
      ? body.fullName
      : typeof body.displayName === "string"
        ? body.displayName
        : body.username,
    cooperativeId,
    cooperativeName: typeof body.cooperativeName === "string" ? body.cooperativeName : null,
    organisationId: typeof body.organisationId === "string" ? body.organisationId : null,
    organisationNom: typeof body.organisationNom === "string" ? body.organisationNom : null,
    organisationType: typeof body.organisationType === "string" ? body.organisationType : null,
    partenaireId: typeof body.partenaireId === "string" ? body.partenaireId : null,
    partenaireNom: typeof body.partenaireNom === "string" ? body.partenaireNom : null,
    mustChangePassword: body.mustChangePassword === true,
    sessionHeures: typeof body.sessionHeures === "number" ? body.sessionHeures : undefined,
  } satisfies ParseSessionUser;
}

/** Résout la coopérative liée par la classe Parse CppUserCooperative. */
async function resolveCooperativeId(config: NonNullable<ReturnType<typeof parseConfig>>, userId: string, directId: string | null) {
  if (directId) return directId;
  const where = encodeURIComponent(JSON.stringify({ user: { __type: "Pointer", className: USER_CLASS, objectId: userId } }));
  const response = await fetch(`${config.baseUrl}/classes/CppUserCooperative?where=${where}&limit=1`, { headers: parseHeaders(config, true) });
  const body = await response.json().catch(() => ({})) as { results?: Array<{ cooperative?: { __type?: string; className?: string; objectId?: string } }>; error?: string };
  if (!response.ok) throw new HttpError(502, `Lecture CppUserCooperative impossible : ${body.error ?? response.statusText}`);
  const pointer = body.results?.[0]?.cooperative;
  return pointer?.__type === "Pointer" && pointer.className === "CppCooperative" && typeof pointer.objectId === "string" ? pointer.objectId : null;
}

async function resolveRole(config: NonNullable<ReturnType<typeof parseConfig>>, user: ParseLoginResponse): Promise<ParseRole | null> {
  // Première étape de migration : le rôle existant est une chaîne sur _User.
  const roleValue = typeof user.role === "string" ? user.role : typeof user.Role === "string" ? user.Role : null;
  const normalizedRole = normalizeRole(roleValue);
  if (normalizedRole) return normalizedRole;

  if (typeof user.className === "string" && user.className !== USER_CLASS) return null;
  // On accepte un champ role de compatibilité, mais la source privilégiée est
  // un pointeur Parse vers la classe native _Role.
  const pointer = user.role;
  if (pointer && typeof pointer === "object" && (pointer as { __type?: string }).__type === "Pointer" && (pointer as { className?: string }).className === ROLE_CLASS) {
    const objectId = (pointer as { objectId?: unknown }).objectId;
    if (typeof objectId !== "string") return null;
    if (!config.masterKey) return null;
    const response = await fetch(`${config.baseUrl}/roles/${encodeURIComponent(objectId)}`, {
      headers: parseHeaders(config, true),
    });
    if (!response.ok) return null;
    const role = (await response.json().catch(() => ({}))) as { name?: unknown };
    return typeof role.name === "string" && ROLES.includes(role.name as ParseRole) ? role.name as ParseRole : null;
  }
  return typeof pointer === "string" && ROLES.includes(pointer as ParseRole) ? pointer as ParseRole : null;
}

function normalizeRole(value: string | null): ParseRole | null {
  if (!value) return null;
  const normalized = value.trim().toUpperCase().replace(/^ROLE[_-]/, "");
  return ROLES.includes(normalized as ParseRole) ? normalized as ParseRole : null;
}

function parseHeaders(config: NonNullable<ReturnType<typeof parseConfig>>, master = false) {
  return {
    "X-Parse-Application-Id": config.appId,
    "X-Parse-REST-API-Key": config.restKey,
    ...(master ? { "X-Parse-Master-Key": config.masterKey } : {}),
  };
}

/** Encode les dates au format attendu par l'API REST Parse. */
function parsePayload(value: unknown): unknown {
  if (value instanceof Date) return { __type: "Date", iso: value.toISOString() };
  if (Array.isArray(value)) return value.map(parsePayload);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, parsePayload(v)]));
  return value;
}

/** Lecture serveur des objets Parse, avec pagination pour les tableaux du dashboard. */
export async function findAllParse<T extends ParseObject>(className: string, where: Record<string, unknown> = {}) {
  const config = parseConfig();
  if (!config) throw new HttpError(503, "La configuration Parse Server est incomplète.");

  const limit = 1000;
  const results: T[] = [];
  for (let skip = 0; ; skip += limit) {
    const params = new URLSearchParams({ where: JSON.stringify(where), limit: String(limit), skip: String(skip) });
    let response: Response;
    try {
      response = await fetch(`${config.baseUrl}/classes/${encodeURIComponent(className)}?${params}`, { headers: parseHeaders(config, true) });
    } catch {
      throw new HttpError(503, "Le service de données Parse est temporairement indisponible.");
    }
    const body = (await response.json().catch(() => ({}))) as { results?: T[]; error?: string };
    if (!response.ok) throw new HttpError(502, `Lecture Parse ${className} impossible : ${body.error ?? response.statusText}`);
    const page = body.results ?? [];
    results.push(...page);
    if (page.length < limit) return results;
  }
}

/** Met à jour un objet Parse depuis une route serveur. */
export async function updateParse<T extends ParseObject>(className: string, objectId: string, data: Record<string, unknown>) {
  const config = parseConfig();
  if (!config) throw new HttpError(503, "La configuration Parse Server est incomplète.");
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/classes/${encodeURIComponent(className)}/${encodeURIComponent(objectId)}`, {
      method: "PUT",
      headers: parseHeaders(config, true),
      body: JSON.stringify(parsePayload(data)),
    });
  } catch {
    throw new HttpError(503, "Le service de données Parse est temporairement indisponible.");
  }
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new HttpError(502, `Mise à jour Parse ${className} impossible : ${body.error ?? response.statusText}`);
  return body as T;
}

/** Crée un objet Parse depuis une route serveur. */
export async function createParse<T extends ParseObject>(className: string, data: Record<string, unknown>) {
  const config = parseConfig();
  if (!config) throw new HttpError(503, "La configuration Parse Server est incomplÃ¨te.");
  const response = await fetch(`${config.baseUrl}/classes/${encodeURIComponent(className)}`, {
    method: "POST",
    headers: { ...parseHeaders(config, true), "Content-Type": "application/json" },
    body: JSON.stringify(parsePayload(data)),
  });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new HttpError(502, `CrÃ©ation Parse ${className} impossible : ${body.error ?? response.statusText}`);
  return body as T;
}

/** Supprime un objet Parse depuis une route serveur. */
export async function deleteParse(className: string, objectId: string) {
  const config = parseConfig();
  if (!config) throw new HttpError(503, "La configuration Parse Server est incomplète.");
  const response = await fetch(`${config.baseUrl}/classes/${encodeURIComponent(className)}/${encodeURIComponent(objectId)}`, {
    method: "DELETE",
    headers: parseHeaders(config, true),
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new HttpError(502, `Suppression Parse ${className} impossible : ${body.error ?? response.statusText}`);
  return body;
}
