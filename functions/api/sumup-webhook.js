// Ancienne adresse du webhook SumUp (bloquée par Cloudflare Access, qui couvre /api/sumup*). Les nouveaux paiements utilisent /api/paiement-webhook.
export { onRequestPost } from './paiement-webhook.js';
