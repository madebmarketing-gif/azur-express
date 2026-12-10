# Azur Express Delivery

Site vitrine une page : coursier scooter et voiture, Cannes – Monaco.
Réglages dans `index.html` : objet `CONFIG` (numéro WhatsApp, adresse Formspree).

## Paiement en ligne (Stripe + Cloudflare Pages)

- `functions/api/checkout.js` : recalcule le prix côté serveur et crée la page de paiement Stripe (carte réservée, débit à la confirmation : bouton « Capturer » dans Stripe, sous 7 jours).
- `merci.html` : page affichée après le paiement.
- Variable à définir dans Cloudflare Pages → Settings → Variables : `STRIPE_SECRET_KEY` (clé `sk_test_…` pour les essais, puis `sk_live_…`).
- La grille de prix existe en deux exemplaires (index.html et functions/api/checkout.js) : toute modification doit être faite dans les deux.
- Sur GitHub Pages, le paiement ne fonctionne pas (pas de fonction serveur) : le formulaire affiche « Paiement indisponible » avec un lien WhatsApp.
