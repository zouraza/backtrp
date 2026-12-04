import { HttpError } from "./auth.js";
function adelyaConfig() {
    const apiKey = process.env.ADELYA_API_KEY;
    const username = process.env.ADELYA_USERNAME;
    const password = process.env.ADELYA_PASSWORD;
    const qa = process.env.ADELYA_QA === "yes";
    const url = qa ? process.env.ADELYA_QA_URL : process.env.ADELYA_PROD_URL;
    if (!apiKey || !username || !password || !url)
        throw new HttpError(503, "La configuration Adelya est incomplète.");
    return { apiKey, username, password, url };
}
async function adelyaRequest(action, data) {
    const { apiKey, username, password, url } = adelyaConfig();
    const authorization = `Basic ${Buffer.from(`${apiKey};${username}:${password}`).toString("base64")}`;
    let response;
    let requestUrl = url;
    try {
        const request = {
            method: "POST",
            headers: { Authorization: authorization, "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ json_header: `{action:"${action}"}`, json_data: JSON.stringify(data) }),
            redirect: "manual",
        };
        for (let redirect = 0; redirect <= 2; redirect++) {
            response = await fetch(requestUrl, request);
            if (![301, 302, 303, 307, 308].includes(response.status))
                break;
            const location = response.headers.get("location");
            if (!location)
                break;
            requestUrl = new URL(location, requestUrl).toString();
        }
    }
    catch {
        throw new HttpError(502, "Adelya est indisponible.");
    }
    if (!response)
        throw new HttpError(502, "Adelya n'a pas répondu.");
    const raw = await response.text();
    let result = {};
    try {
        result = JSON.parse(raw);
    }
    catch { /* Adelya peut répondre avec un contenu non JSON. */ }
    if (!response.ok || result.ApiReturn?.code === "ERROR") {
        const detail = result.ApiReturn?.message || raw.replace(/\s+/g, " ").slice(0, 300);
        throw new HttpError(502, `Adelya a refusé la demande (HTTP ${response.status})${detail ? ` : ${detail}` : "."}`);
    }
    return { result, raw };
}
/** Crée le membre Adelya représentant une coopérative CPP-CREDIT. */
export async function persistAdelyaCooperative(nomCooperative) {
    const idGroup = Number(process.env.ADELYA_ID_PARTENAIRE_CPP_CREDIT ?? 36822);
    if (!Number.isInteger(idGroup) || idGroup <= 0)
        throw new HttpError(503, "ADELYA_ID_PARTENAIRE_CPP_CREDIT est invalide.");
    const data = {
        FidelityMember: {
            type: "C",
            src: "TRANSPORT",
            name: nomCooperative,
            firstname: "COOPERATIVE",
            gender: "COMPANY",
            group: { id: idGroup },
        },
    };
    const { result, raw } = await adelyaRequest("persist", data);
    const findId = (value) => {
        if (!value || typeof value !== "object")
            return null;
        for (const [key, child] of Object.entries(value)) {
            if (key.toLowerCase() === "id" && (typeof child === "string" || typeof child === "number"))
                return String(child);
            const nested = findId(child);
            if (nested)
                return nested;
        }
        return null;
    };
    const idAdelya = findId(result.FidelityMember) ?? findId(result);
    if (!idAdelya)
        throw new HttpError(502, `Adelya n'a pas retourné l'identifiant de la coopérative : ${raw.slice(0, 300)}`);
    return { idAdelya, response: result, data };
}
/** Ajoute des crédits fidélité dans Adelya (QA ou production selon la configuration). */
export async function persistAdelyaCredit(idAdelya, nbCredit) {
    const apiKey = process.env.ADELYA_API_KEY;
    const username = process.env.ADELYA_USERNAME;
    const password = process.env.ADELYA_PASSWORD;
    const qa = process.env.ADELYA_QA === "yes";
    const url = qa ? process.env.ADELYA_QA_URL : process.env.ADELYA_PROD_URL;
    const idGroup = Number(process.env.ADELYA_ID_GROUP ?? 36824);
    if (!apiKey || !username || !password || !url) {
        throw new HttpError(503, "La configuration Adelya est incomplète.");
    }
    if (!Number.isInteger(idGroup) || idGroup <= 0) {
        throw new HttpError(503, "ADELYA_ID_GROUP est invalide.");
    }
    const data = {
        AdEvent: {
            member: { id: /^\\d+$/.test(idAdelya) ? Number(idAdelya) : idAdelya },
            type: "addCredit",
            fvalue: nbCredit,
            univers: "CREDIT",
            Group: { id: idGroup },
        },
    };
    const authorization = `Basic ${Buffer.from(`${apiKey};${username}:${password}`).toString("base64")}`;
    let response;
    let requestUrl = url;
    try {
        const request = {
            method: "POST",
            headers: { Authorization: authorization, "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ "json_header": '{action:"persist"}', "json_data": JSON.stringify(data) }),
            redirect: "manual",
        };
        for (let redirect = 0; redirect <= 2; redirect++) {
            response = await fetch(requestUrl, request);
            if (![301, 302, 303, 307, 308].includes(response.status))
                break;
            const location = response.headers.get("location");
            if (!location)
                break;
            requestUrl = new URL(location, requestUrl).toString();
        }
    }
    catch {
        throw new HttpError(502, "Adelya est indisponible.");
    }
    if (!response)
        throw new HttpError(502, "Adelya n'a pas répondu.");
    const raw = await response.text();
    let result = {};
    try {
        result = JSON.parse(raw);
    }
    catch { /* Adelya peut répondre avec un contenu non JSON. */ }
    const apiError = result.ApiReturn?.code === "ERROR";
    if (!response.ok || apiError) {
        const detail = result.ApiReturn?.message || raw.replace(/\s+/g, " ").slice(0, 300);
        const sentData = JSON.stringify(data);
        throw new HttpError(502, `Adelya a refusé l'ajout de crédit (HTTP ${response.status})${detail ? ` : ${detail}` : "."} Data envoyé : ${sentData}`);
    }
    return result;
}
/** Lit le solde de crédit du membre Adelya avec l'action show. */
export async function showAdelyaCredit(idAdelya) {
    const apiKey = process.env.ADELYA_API_KEY;
    const username = process.env.ADELYA_USERNAME;
    const password = process.env.ADELYA_PASSWORD;
    const qa = process.env.ADELYA_QA === "yes";
    const url = qa ? process.env.ADELYA_QA_URL : process.env.ADELYA_PROD_URL;
    if (!apiKey || !username || !password || !url)
        throw new HttpError(503, "La configuration Adelya est incomplète.");
    const data = { FidelityMember: { id: /^\d+$/.test(idAdelya) ? Number(idAdelya) : idAdelya } };
    const authorization = `Basic ${Buffer.from(`${apiKey};${username}:${password}`).toString("base64")}`;
    let response;
    let requestUrl = url;
    try {
        const request = { method: "POST", headers: { Authorization: authorization, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ json_header: '{action:"show"}', json_data: JSON.stringify(data) }), redirect: "manual" };
        for (let redirect = 0; redirect <= 2; redirect++) {
            response = await fetch(requestUrl, request);
            if (![301, 302, 303, 307, 308].includes(response.status))
                break;
            const location = response.headers.get("location");
            if (!location)
                break;
            requestUrl = new URL(location, requestUrl).toString();
        }
    }
    catch {
        throw new HttpError(502, "Adelya est indisponible.");
    }
    if (!response)
        throw new HttpError(502, "Adelya n'a pas répondu.");
    const raw = await response.text();
    let result = {};
    try {
        result = JSON.parse(raw);
    }
    catch { /* réponse non JSON */ }
    if (!response.ok || result.ApiReturn?.code === "ERROR")
        throw new HttpError(502, `Lecture du crédit Adelya impossible${result.ApiReturn?.message ? ` : ${result.ApiReturn.message}` : "."}`);
    const findCredit = (value) => {
        if (value && typeof value === "object") {
            for (const [key, child] of Object.entries(value)) {
                if (key.toLowerCase() === "nbcredit") {
                    const number = Number(child);
                    if (Number.isFinite(number))
                        return number;
                }
                const nested = findCredit(child);
                if (nested !== undefined)
                    return nested;
            }
        }
        return undefined;
    };
    const credit = findCredit(result);
    if (credit === undefined)
        throw new HttpError(502, `Le solde Adelya est absent de la réponse : ${raw.slice(0, 300)}`);
    return { credit, response: result };
}
