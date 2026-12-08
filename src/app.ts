import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import { ZodError } from "zod";
import { Prisma } from "@prisma/client";
import { HttpError, readSession } from "./auth.js";
import { authRouter } from "./routes/auth.js";
import { cooperativeRouter } from "./routes/cooperative.js";
import { vehiculesRouter } from "./routes/vehicules.js";
import { chauffeursRouter } from "./routes/chauffeurs.js";
import { referenceRouter } from "./routes/reference.js";
import { smsRouter } from "./routes/sms.js";
import { planningRouter } from "./routes/planning.js";
import { planningV2Router } from "./routes/planningV2.js";
import { vehiculesV2Router } from "./routes/vehiculesV2.js";
import { reseauRouter } from "./routes/reseau.js";
import { coopV2Router } from "./routes/coopV2.js";
import { payRouter } from "./routes/pay.js";
import { organisationsRouter } from "./routes/organisations.js";
import { servicesRouter } from "./routes/services.js";
import { piecesRouter } from "./routes/servicesPieces.js";
import { rendezvousRouter } from "./routes/rendezvous.js";
import { membresRouter } from "./routes/membres.js";
import { equipesRouter } from "./routes/equipes.js";
import { reservationsRouter } from "./routes/reservations.js";
import { apiPubliqueRouter } from "./routes/apiPublique.js";
import { apiGestionRouter } from "./routes/apiGestion.js";
import { activitesRouter } from "./routes/activitesRoutes.js";
import { materielRouter } from "./routes/materiel.js";
import { departsRouter, partageRouter } from "./routes/departs.js";
import { espaceRouter } from "./routes/espace.js";
import { espaceParseDashboardRouter } from "./routes/espaceParseDashboard.js";
import { espaceParseProfilRouter } from "./routes/espaceParseProfil.js";
import { espaceParseServicesRouter } from "./routes/espaceParseServices.js";
import { servicesParsePointsVenteRouter } from "./routes/servicesParsePointsVente.js";
import { espaceParseMembresRouter } from "./routes/espaceParseMembres.js";
import { documentsV2Router } from "./routes/documentsV2.js";
import { distributionRouter } from "./routes/distribution.js";
import { tableauDeBordRouter } from "./routes/tableauDeBord.js";
import { locauxRouter } from "./routes/locaux.js";
import { exploitationRouter } from "./routes/exploitation.js";
import { rapportJson, rapportXlsx, rapportsRouter } from "./routes/rapports.js";
import multer from "multer";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  const origins = (process.env.WEB_ORIGIN ?? "http://localhost:5180").split(",").map((value) => value.trim()).filter(Boolean);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && origins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());
  app.use(readSession);

  // Rapport Parse sans restriction de rôle ni middleware d’un autre routeur.
  app.get("/api/rapport-cooperative", rapportJson);
  app.get("/api/rapport-cooperative.xlsx", rapportXlsx);

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.use("/api/auth", authRouter);
  app.use("/api/partage", partageRouter); // manifeste et quitus partagés (lien WhatsApp, QR)
  app.use("/api/public/v1", apiPubliqueRouter); // API de réservation (clé X-API-Key)
  app.use("/api/cooperative", cooperativeRouter);
  app.use("/api/vehicules", vehiculesRouter);
  app.use("/api/chauffeurs", chauffeursRouter);
  app.use("/api/planning", planningRouter);
  app.use("/api/v2", planningV2Router);
  app.use("/api/v2", vehiculesV2Router);
  app.use("/api/reseau", reseauRouter);
  app.use("/api/coop-v2", coopV2Router);
  app.use("/api/services", servicesRouter);
  app.use("/api/services", piecesRouter); // pièces paramétrées, formulaires, cagnotte
  app.use("/api/services", rendezvousRouter); // planning de prestation, créneaux de rendez-vous
  app.use("/api", equipesRouter); // /api/equipe/*, /api/indisponibilites*
  app.use("/api", materielRouter); // /api/materiel/* : gestion du matériel
  app.use("/api", exploitationRouter); // /api/exploitation/* : matériel mis à disposition par la gare (équipe logistique)
  app.use("/api", locauxRouter); // /api/locaux/* : locaux des gares, locations, gares gérées, réseau CPP
  app.use("/api", activitesRouter); // /api/activites, /api/activites/cooperative
  app.use("/api", tableauDeBordRouter); // /api/tableau-de-bord (filtre et regroupement par activité)
  app.use("/api", distributionRouter); // accords de distribution, relevés de commissions, bordereau des assurés
  app.use("/api", documentsV2Router); // /api/documents-v2/*
  app.use("/api", espaceParseDashboardRouter); // tableau de bord Parse, avant les anciennes routes Prisma
  app.use("/api", espaceParseProfilRouter); // profil Parse, avant l'ancienne route Prisma
  app.use("/api", espaceParseServicesRouter); // services Parse, avant l'ancienne route Prisma
  app.use("/api/services", servicesParsePointsVenteRouter); // points de vente Parse
  app.use("/api", espaceParseMembresRouter); // membres Parse
  app.use("/api", espaceRouter); // /api/espace/* : espaces partenaire et organisation
  app.use("/api", departsRouter); // /api/departs/*, /api/manifestes, /api/versements, /api/quitus
  app.use("/api", apiGestionRouter); // /api/admin/api-clients*, /api/admin/api/* : gestion des API (super admin)
  app.use("/api", reservationsRouter); // /api/reservations*, /api/options-voyage, /api/planning-destinations
  app.use("/api", membresRouter); // /api/membres/*, /api/epass/*, /api/membres-fichiers/*
  app.use("/api", organisationsRouter); // /api/organisations/*, /api/cooperatives (super admin)
  app.use("/api", payRouter); // /api/reseau/lignes/:id/{matrice,vente-en-ligne,publier} et /api/pay/*
  app.use("/api", referenceRouter);
  app.use("/api", smsRouter);
  app.use("/api", rapportsRouter);

  app.use("/api", (_req, res) => res.status(404).json({ error: "Ressource introuvable." }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: err.code === "LIMIT_FILE_SIZE" ? "Fichier trop volumineux (8 Mo maximum)." : "Envoi de fichier invalide." });
    }
    if (err instanceof ZodError) {
      return res.status(400).json({ error: err.issues[0]?.message ?? "Données invalides.", issues: err.issues });
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return res.status(409).json({ error: "Cet enregistrement existe déjà." });
    }
    console.error(err);
    res.status(500).json({ error: "Une erreur est survenue." });
  });

  return app;
}
