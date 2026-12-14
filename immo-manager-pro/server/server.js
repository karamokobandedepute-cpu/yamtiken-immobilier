import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import helmet from 'helmet';
import compression from 'compression';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import logger, { httpLogger } from './lib/logger.js';

// Patch global BigInt pour la sérialisation JSON (PostgreSQL COUNT/SUM renvoient BigInt)
BigInt.prototype.toJSON = function () {
  return Number(this);
};

// Routes
import authRoutes from './routes/auth.routes.js';
import userRoutes from './routes/user.routes.js';
import clientRoutes from './routes/client.routes.js';
import bienRoutes from './routes/bien.routes.js';
import contratRoutes from './routes/contrat.routes.js';
// import paiementRoutes from './routes/paiement.routes.js'; // Supprimé - doublon avec payment.routes
import visiteRoutes from './routes/visite.routes.js';
import dashboardRoutes from './routes/dashboard.routes.js';
import documentRoutes from './routes/document.routes.js';
import notificationRoutes from './routes/notification.routes.js';
import buildingRoutes from './routes/building.routes.js';
import referrerRoutes from './routes/referrer.routes.js';
import leaseRoutes from './routes/lease.routes.js';
import paymentRoutes from './routes/payment.routes.js';
import alerteRoutes from './routes/alerte.routes.js';
import recouvrementRoutes from './routes/recouvrement.routes.js';
import commissionRoutes from './routes/commission.routes.js';
import adminRoutes from './routes/admin.routes.js';
import exportRoutes from './routes/export.routes.js';
import auditRoutes from './routes/audit.routes.js';
import caisseRoutes from './routes/caisse.routes.js';
import extranetRoutes from './routes/extranet.routes.js';
import etatLieuxRoutes from './routes/etatLieux.routes.js';
import iaRoutes from './routes/ia.routes.js';
import uploadRoutes from './routes/upload.routes.js';
import cronService from './services/cron.service.js';
import { initSocket } from './lib/socket.js';
import prisma from './lib/prisma.js';
import { apiLimiter, loginLimiter, strictLimiter } from './middlewares/rateLimiter.js';
// import { auditMiddleware } from './middlewares/audit.middleware.js'; // Middleware audit global

dotenv.config({ path: '../.env' });

// Vérification des variables critiques au démarrage
if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    console.error('❌ ERREUR CRITIQUE: JWT_SECRET manquant en production. Arrêt du serveur.');
    process.exit(1);
  }
  console.warn('⚠️ AVERTISSEMENT: JWT_SECRET manquant dans l\'environnement — utilisation d\'une clé par défaut temporaire pour le développement.');
  process.env.JWT_SECRET = 'yamtiken_jwt_secret_coolify_2026_default_key_change_me';
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 5000;

const VPS_FRONTEND_ORIGIN = process.env.VPS_FRONTEND_ORIGIN || 'http://localhost:4000'
const VPS_API_ORIGIN = process.env.VPS_API_ORIGIN || 'http://localhost:5000'

// Middlewares de sécurité
const isDev = process.env.NODE_ENV !== 'production'
app.use(helmet({
  contentSecurityPolicy: isDev ? false : {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https://*.supabase.co", VPS_API_ORIGIN],
      connectSrc: [
        "'self'",
        "https://*.supabase.co",
        "ws://localhost:*",
        "wss://localhost:*",
        "http://localhost:*",
        "http://127.0.0.1:*",
        VPS_FRONTEND_ORIGIN,
        VPS_API_ORIGIN,
        "https://yamtiken2026.online",
        "https://www.yamtiken2026.online",
        "wss://yamtiken2026.online",
        process.env.CLIENT_URL || "http://localhost:5173"
      ],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameSrc: ["'none'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
const PROD_ALLOWED_ORIGINS = [
  process.env.CLIENT_URL || 'https://yamtiken2026.online',
  'https://yamtiken2026.online',
  'https://www.yamtiken2026.online',
  VPS_FRONTEND_ORIGIN,
  'app://localhost',  // electron-serve (Electron packaged)
  'http://localhost:5173', // Electron dev
  'http://localhost:4173', // Vite preview
  'http://localhost:3000', // React dev server default
]

// Origines personnalisées via env (ex: pour inclure d'autres IP ou domaines)
if (process.env.ALLOWED_ORIGINS) {
  process.env.ALLOWED_ORIGINS.split(',').forEach(o => PROD_ALLOWED_ORIGINS.push(o.trim()))
}

app.use(cors({
  origin: process.env.NODE_ENV === 'production'
    ? (origin, callback) => {
        // Autoriser si l'origine est reconnue, ou si CORS_ALLOW_ALL est activé
        if (!origin || PROD_ALLOWED_ORIGINS.includes(origin) || process.env.CORS_ALLOW_ALL === 'true') {
          callback(null, true)
        } else {
          // Autoriser dynamiquement les connexions locales (ex: tester via IP sur mobile)
          const isLocalNetwork = /^https?:\/\/(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(origin);
          if (isLocalNetwork) {
            callback(null, true)
          } else {
            callback(new Error(`CORS bloqué: origine non autorisée → ${origin}`))
          }
        }
      }
    : true, // Dev : accepte toutes les origines
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin'],
  exposedHeaders: ['Content-Range', 'X-Content-Range'],
  maxAge: 86400
}));

// Rate limiting global
app.use('/api/', apiLimiter);
app.use('/api/auth/login', loginLimiter);

// Rate limiting strict sur routes sensibles
app.use('/api/admin', strictLimiter);
app.use('/api/payments', strictLimiter);
app.use('/api/leases', strictLimiter);

// Compression HTTP (réduit 60-80% la taille des réponses)
app.use(compression());

// Middlewares de parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Logger HTTP structuré (Winston)
app.use(httpLogger);

// Servir les uploads
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Health check avec vérification DB (accessible sur /health et /api/health, GET et HEAD)
const healthCheckHandler = async (req, res) => {
  let dbStatus = 'connected';
  let dbError = null;
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (error) {
    dbStatus = 'disconnected';
    dbError = error.message;
  }

  res.status(200).json({ 
    status: dbStatus === 'connected' ? 'ok' : 'degraded',
    backend: 'connected',
    database: dbStatus,
    message: dbStatus === 'connected' 
      ? 'YAMTIKEN CRM - Système opérationnel' 
      : 'YAMTIKEN CRM - Backend actif, attente base de données',
    error: dbError,
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development'
  });
};

app.all('/health', healthCheckHandler);
app.all('/api/health', healthCheckHandler);

// Réécriture automatique si /api/ est omis par le frontend (compatibilité totale)
const API_SEGMENTS = ['auth', 'dashboard', 'users', 'clients', 'biens', 'contrats', 'visites', 'documents', 'notifications', 'buildings', 'referrers', 'leases', 'payments', 'alertes', 'recouvrement', 'commissions', 'admin', 'export', 'audit', 'caisse', 'etats-lieux', 'ia', 'upload', 'extranet'];
app.use((req, res, next) => {
  if (!req.url.startsWith('/api') && !req.url.startsWith('/uploads') && !req.url.startsWith('/health')) {
    const firstSegment = req.url.split('/')[1]?.split('?')[0];
    if (API_SEGMENTS.includes(firstSegment)) {
      req.url = `/api${req.url}`;
    }
  }
  next();
});

// ============================================
// ORDRE DES ROUTES CRITIQUE - NE PAS MODIFIER
// Les routes spécifiques DOIVENT être avant simpleRoutes (wildcard /api/*)
// ============================================

// 1. Routes publiques (pas d'auth)
app.use('/api/auth', authRoutes);

// 2. Routes spécifiques (AVANT simpleRoutes pour éviter interception)
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/users', userRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/biens', bienRoutes);
app.use('/api/contrats', contratRoutes);
app.use('/api/visites', visiteRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/buildings', buildingRoutes);
app.use('/api/referrers', referrerRoutes);
app.use('/api/leases', leaseRoutes);
app.use('/api/payments', paymentRoutes); // ✅ Réactivé pour la gestion des paiements
app.use('/api/alertes', alerteRoutes);
app.use('/api/recouvrement', recouvrementRoutes);
app.use('/api/commissions', commissionRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/export', exportRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/caisse', caisseRoutes);
app.use('/api/extranet', extranetRoutes);
app.use('/api/etats-lieux', etatLieuxRoutes);
app.use('/api/ia', iaRoutes);
app.use('/api/upload', uploadRoutes);

// ============================================
// PRODUCTION : Servir le frontend React build
// ============================================
if (process.env.NODE_ENV === 'production') {
  const clientDist = path.join(__dirname, '..', 'client', 'dist');
  app.use(express.static(clientDist));

  // Toutes les routes non-API renvoient index.html (React Router SPA)
  app.get('*', (req, res, next) => {
    if (req.originalUrl.startsWith('/api')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// Gestion des erreurs 404 (API uniquement)
app.use((req, res) => {
  res.status(404).json({ 
    message: 'Route non trouvée',
    path: req.originalUrl 
  });
});

// Gestion globale des erreurs
app.use((err, req, res, next) => {
  // Logger l'erreur complète côté serveur (jamais envoyée au client)
  logger.error('Erreur non gérée', {
    message: err?.message,
    stack: err?.stack,
    method: req.method,
    url: req.originalUrl,
    user: req.user?.email || 'anonymous'
  });
  
  // Si erreur de CONNEXION DB uniquement (pas les erreurs de validation/contrainte)
  const DB_CONNECTION_CODES = ['P1001', 'P1002', 'P1003', 'P1008', 'P1009', 'P1010', 'P1017'];
  const isPrismaError = DB_CONNECTION_CODES.includes(err?.code) ||
                         err?.message?.includes('ENOTFOUND') ||
                         err?.message?.includes('ECONNREFUSED') ||
                         err?.message?.includes("Can't reach database server");
  
  if (isPrismaError && req.method === 'GET') {
    return res.status(200).json({ 
      data: [], 
      pagination: { page: 1, limit: 20, total: 0, totalPages: 0 },
      stats: {},
      _warning: 'DB temporairement inaccessible'
    });
  }
  
  // JAMAIS envoyer le vrai message d'erreur au client
  res.status(err.status || 500).json({
    message: 'Erreur interne du serveur'
  });
});

// Handlers globaux pour empêcher les crashes
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection', { reason: reason?.message || reason });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception', { message: error?.message, stack: error?.stack });
});

// ============================================================
// 🔐 AUTO-BOOTSTRAP — PREMIER DÉMARRAGE (Zéro intervention)
// Si l'admin SUPER_ADMIN_EMAIL n'existe PAS ENCORE en DB → on le crée
// automatiquement avec le mot de passe officiel de setup-admin.js.
// Zéro curl, zéro SQL, zéro action manuelle.
// Utilise bcrypt (même package que auth.routes.js ligne 2) pour 100% compatibilité.
// ============================================================
async function bootstrapSuperAdmin() {
  try {
    const EMAIL = (process.env.SUPER_ADMIN_EMAIL || 'munokolive@gmail.com').toLowerCase();
    const PWD = process.env.SUPER_ADMIN_PASSWORD || '77916407@Mu';

    const existing = await prisma.user.findUnique({
      where: { email: EMAIL },
      select: { id: true, email: true, role: true, actif: true, verified: true, password: true }
    }).catch(() => null);

    const hashed = await bcrypt.hash(PWD, 10);
    // VÉRIFICATION SYSTÉMATIQUE APRÈS HASH
    const preVerify = await bcrypt.compare(PWD, hashed);
    if (!preVerify) {
      logger.error('[AUTO-BOOTSTRAP] FATAL bcrypt.compare contre son propre hash a échoué');
      console.error('[AUTO-BOOTSTRAP] FATAL: self-hash verification failed. STOP.');
      return;
    }

    let user;
    let mode;
    if (!existing) {
      mode = 'CREATED';
      user = await prisma.user.create({
        data: {
          email: EMAIL,
          password: hashed,
          nom: 'KOLIVE',
          prenom: 'Muno',
          role: 'SUPER_ADMIN',
          actif: true,
          verified: true
        },
        select: { id: true, email: true, role: true, actif: true, verified: true, password: true }
      });
    } else {
      mode = 'UPDATED';
      user = await prisma.user.update({
        where: { id: existing.id },
        data: {
          password: hashed,
          nom: 'KOLIVE',
          prenom: 'Muno',
          role: 'SUPER_ADMIN',
          actif: true,
          verified: true
        },
        select: { id: true, email: true, role: true, actif: true, verified: true, password: true }
      });
    }

    // VÉRIFICATION FINALE APRÈS INSERT/UPDATE
    const verifyAfterInsert = await bcrypt.compare(PWD, user.password);

    logger.info(`[AUTO-BOOTSTRAP] SUPER_ADMIN ${mode}`, {
      id: user.id,
      email: user.email,
      role: user.role,
      hashVerifOK: verifyAfterInsert,
      hashLength: user.password.length,
      hashPrefix: user.password.substring(0, 7)
    });

    console.log('');
    console.log('============================================================');
    console.log('[AUTO-BOOTSTRAP] ✅ SUPER ADMIN SYNCHRONISÉ');
    console.log(`   Mode        : ${mode}`);
    console.log(`   ID DB       : ${user.id}`);
    console.log(`   Email       : ${EMAIL}`);
    console.log(`   Mot de passe: ${PWD}`);
    console.log(`   Role        : ${user.role}`);
    console.log(`   Hash bcrypt : ${user.password.substring(0, 15)}... (len=${user.password.length})`);
    console.log(`   bcrypt.verify(PWD, hash) → ${verifyAfterInsert ? '✅ OUI' : '❌ NON'}`);
    console.log('   Connecte-toi MAINTENANT sur le site !');
    console.log('============================================================');
    console.log('');
  } catch (error) {
    const m = error?.message || String(error);
    logger.warn('[AUTO-BOOTSTRAP] Erreur création admin', { message: m, code: error?.code, stack: error?.stack?.substring(0, 200) });
    console.error('[AUTO-BOOTSTRAP] ❌ Erreur:', m);
  }
}
bootstrapSuperAdmin();

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`
╔════════════════════════════════════════════════════════╗
║        🏢 IMMO MANAGER PRO - YAMTIKEN BEHEMOTH         ║
║                                                        ║
║        API démarrée sur http://localhost:${PORT}        ║
╚════════════════════════════════════════════════════════╝
  `);
  
  // Démarrer le service CRON pour les alertes automatiques (6h alertes, 7h email, 8h retards)
  cronService.start();
});

// Initialisation des WebSockets
initSocket(server);


// Graceful shutdown
const gracefulShutdown = (signal) => {
  console.log(`\n🛑 Signal ${signal} reçu. Arrêt gracieux en cours...`);
  cronService.stop();
  server.close(async () => {
    try {
      await prisma.$disconnect();
      console.log('✅ Connexions DB fermées.');
    } catch (e) {
      console.error('Erreur fermeture DB:', e);
    }
    process.exit(0);
  });
  // Force exit après 10 secondes
  setTimeout(() => {
    console.error('⚠️  Arrêt forcé après timeout.');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

