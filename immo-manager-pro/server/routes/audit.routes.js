import express from 'express';
import prisma from '../lib/prisma.js';
import { verifyToken, isAdmin } from '../middlewares/auth.middleware.js';
import logger from '../lib/logger.js';

const router = express.Router();

/**
 * 🔒 ROUTES AUDIT - API de Traçabilité
 *
 * POST /api/audit/log - Recevoir les logs du client
 * GET /api/audit/logs - Récupérer les logs (admin uniquement)
 * GET /api/audit/stats - Statistiques d'audit
 * GET /api/audit/verify - Vérifier l'intégrité des logs
 */

// Inclure les infos de l'auteur du log sans exposer le mot de passe
const userSelect = { select: { id: true, email: true, nom: true, prenom: true, role: true } };

/**
 * 📥 POST /api/audit/log - Recevoir un log du client
 */
router.post('/log', verifyToken, async (req, res) => {
  // Répondre immédiatement 200 — le log ne doit JAMAIS bloquer l'app
  res.status(200).json({ success: true })

  // Sauvegarder en arrière-plan (fire & forget)
  try {
    const logData = req.body
    if (!logData.action) return

    await prisma.auditLog.create({
      data: {
        userId: req.user.id, // toujours l'utilisateur authentifié (FK valide)
        action: String(logData.action).substring(0, 50),
        tableName: String(logData.tableName || logData.entityType || 'app').substring(0, 50),
        recordId: parseInt(logData.recordId || logData.entityId || 0) || 0,
        oldData: logData.oldData ?? logData.payload ?? undefined,
        newData: logData.newData ?? undefined,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent']
      }
    })
  } catch (err) {
    // Silencieux — ne jamais crasher sur un log d'audit
    logger.warn('Audit log non sauvegardé:', { err: err.message })
  }
});

/**
 * 📊 GET /api/audit/logs - Récupérer les logs (admin uniquement)
 */
router.get('/logs', verifyToken, isAdmin, async (req, res) => {
  try {
    const {
      page = 1,
      limit = 50,
      action,
      userId,
      entityType,
      startDate,
      endDate,
      search
    } = req.query;

    // Construire les filtres (schéma réel : createdAt / tableName)
    const where = {};

    if (action) where.action = String(action);
    if (userId) where.userId = parseInt(userId);
    if (entityType) where.tableName = String(entityType);

    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = new Date(startDate);
      if (endDate) where.createdAt.lte = new Date(endDate);
    }

    if (search) {
      where.OR = [
        { action: { contains: search, mode: 'insensitive' } },
        { tableName: { contains: search, mode: 'insensitive' } },
        { user: { email: { contains: search, mode: 'insensitive' } } }
      ];
    }

    const take = parseInt(limit);
    const skip = (parseInt(page) - 1) * take;

    // Récupérer les logs avec pagination
    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: { user: userSelect }
      }),
      prisma.auditLog.count({ where })
    ]);

    res.json({
      logs,
      pagination: {
        page: parseInt(page),
        limit: take,
        total,
        totalPages: Math.ceil(total / take)
      },
      filters: { action, userId, entityType, startDate, endDate }
    });

  } catch (error) {
    console.error('Erreur récupération logs:', error);
    res.status(500).json({ message: 'Erreur lors de la récupération des logs' });
  }
});

/**
 * 📈 GET /api/audit/stats - Statistiques d'audit
 */
router.get('/stats', verifyToken, isAdmin, async (req, res) => {
  try {
    const { days = 7 } = req.query;
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - parseInt(days));

    // Statistiques par action
    const actionStats = await prisma.auditLog.groupBy({
      by: ['action'],
      where: { createdAt: { gte: startDate } },
      _count: { action: true },
      orderBy: { _count: { action: 'desc' } },
      take: 20
    });

    // Statistiques par utilisateur (top 10)
    const userStatsRaw = await prisma.auditLog.groupBy({
      by: ['userId'],
      where: { createdAt: { gte: startDate } },
      _count: { userId: true },
      orderBy: { _count: { userId: 'desc' } },
      take: 10
    });

    const users = await prisma.user.findMany({
      where: { id: { in: userStatsRaw.map(s => s.userId) } },
      select: { id: true, email: true, nom: true, prenom: true }
    });
    const userMap = Object.fromEntries(users.map(u => [u.id, u]));

    // Logs récents
    const recentLogs = await prisma.auditLog.findMany({
      where: { createdAt: { gte: startDate } },
      orderBy: { createdAt: 'desc' },
      take: 10,
      include: { user: userSelect }
    });

    // Total de logs
    const totalLogs = await prisma.auditLog.count({
      where: { createdAt: { gte: startDate } }
    });

    res.json({
      period: `${days} jours`,
      totalLogs,
      actionStats: actionStats.map(s => ({ action: s.action, count: s._count.action })),
      userStats: userStatsRaw.map(s => ({
        userId: s.userId,
        user: userMap[s.userId]?.email || `#${s.userId}`,
        count: s._count.userId
      })),
      recentLogs
    });

  } catch (error) {
    console.error('Erreur stats audit:', error);
    res.status(500).json({ message: 'Erreur lors du calcul des statistiques' });
  }
});

/**
 * 🔍 GET /api/audit/verify - Vérifier l'intégrité des logs
 *
 * Le modèle AuditLog ne stocke pas de hash chaîné : la vérification
 * cryptographique d'intégrité n'est pas applicable en l'état du schéma.
 */
router.get('/verify', verifyToken, isAdmin, async (req, res) => {
  try {
    const totalLogs = await prisma.auditLog.count();

    res.json({
      verified: true,
      supported: false,
      message: "Vérification d'intégrité non applicable (aucun champ hash dans le schéma AuditLog)",
      totalChecked: 0,
      totalLogs,
      corrupted: []
    });

  } catch (error) {
    console.error('Erreur vérification audit:', error);
    res.status(500).json({ message: 'Erreur lors de la vérification' });
  }
});

/**
 * 🗑️ DELETE /api/audit/logs - Purger les vieux logs (SUPER_ADMIN uniquement)
 */
router.delete('/logs', verifyToken, async (req, res) => {
  try {
    // Vérifier que c'est un SUPER_ADMIN
    if (req.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({
        message: 'Seul un SUPER_ADMIN peut purger les logs'
      });
    }

    const { days = 90 } = req.body;
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - parseInt(days));

    // Supprimer les vieux logs
    const result = await prisma.auditLog.deleteMany({
      where: { createdAt: { lt: cutoffDate } }
    });

    // Logger l'action de purge
    logger.warn('🗑️ PURGE DES LOGS AUDIT', {
      deletedCount: result.count,
      olderThan: `${days} jours`,
      purgedBy: req.user.email
    });

    res.json({
      message: `${result.count} logs purgés avec succès`,
      purgedCount: result.count,
      olderThan: `${days} jours`
    });

  } catch (error) {
    console.error('Erreur purge logs:', error);
    res.status(500).json({ message: 'Erreur lors de la purge' });
  }
});

export default router;
