import type { NextFunction, Request, Response } from "express";

interface CorsOptions {
  origin?: string;
  credentials?: boolean;
}

/** Middleware CORS minimal, compatible avec l'API du package `cors`. */
export function cors(options: CorsOptions = {}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && (!options.origin || origin === options.origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      if (options.credentials) res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.setHeader("Access-Control-Allow-Methods", "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS");
      res.setHeader("Vary", "Origin");
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  };
}
