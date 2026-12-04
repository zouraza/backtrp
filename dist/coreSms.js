import { HttpError } from "./auth.js";
export async function sendCoreSms(to, message) {
    const url = process.env.CORE_SMS_PROD_URL || "https://core.cpp-system.com";
    const agent = process.env.CORE_SMS_AGENT;
    if (!url || !agent)
        throw new HttpError(503, "La configuration Core SMS est incomplète.");
    let response;
    try {
        response = await fetch(`${url.replace(/\/$/, "")}/api/sms`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CORE-AGENT": agent },
            body: JSON.stringify({ source: "TRANSPORT", to, template: null, data: message }),
        });
    }
    catch {
        throw new HttpError(502, "Le service Core SMS est indisponible.");
    }
    const raw = await response.text();
    if (!response.ok)
        throw new HttpError(502, `Core SMS a refusé le numéro ${to} (HTTP ${response.status})${raw ? ` : ${raw.slice(0, 300)}` : "."}`);
    return raw;
}
