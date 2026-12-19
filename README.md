# Azur Express Delivery

Site vitrine une page : coursier scooter et voiture, Cannes – Monaco.
Réglages dans `index.html` : objet `CONFIG` (numéro WhatsApp, adresse Formspree).

## Commande en ligne : fonctionnement

- Le formulaire (index.html) envoie les adresses, le type, le créneau et le mobile ou l'e-mail à `/api/quote`.
- `functions/api/quote.js` lit les règles dans le Google Sheet « Tarifs et règles » (copie gardée 5 min), détecte les zones, calcule le prix (supplément si la route réelle dépasse la médiane), applique l'anti-scan et note la demande dans l'onglet Demandes. Il renvoie un devis signé : le navigateur ne peut pas modifier le prix.
- `functions/api/checkout.js` vérifie le devis signé et crée le lien de paiement SumUp (débit immédiat). Stripe reste en secours si seules les clés Stripe sont présentes.
- `functions/api/sumup-webhook.js` relit le paiement chez SumUp et passe la demande à « Payée » dans le Sheet.
- `functions/api/stripe-webhook.js` : ancienne voie Stripe, inutilisée.
- `lib/core.js` contient le calcul et les protections.
- Sans serveur (GitHub Pages), le formulaire passe en mode démo : prix indicatif, paiement désactivé.

## Mise en route sur Cloudflare Pages

Variables à ajouter (Paramètres → Variables et secrets) :

| Nom | Valeur |
|---|---|
| SHEET_ID | 1wvezwZ5Lk2geC_lbVIQvLX4wb6YjTlV09Fg3pjcu8t8 (Sheet de jeveuxuncoursier@gmail.com) |
| GOOGLE_SA_EMAIL | e-mail du compte de service Google |
| GOOGLE_SA_KEY | clé privée du compte de service (secret) |
| TOKEN_SECRET | texte aléatoire long (secret) |
| STRIPE_SECRET_KEY | sk_test_… puis sk_live_… (secret) |
| STRIPE_WEBHOOK_SECRET | whsec_… (secret) |
| GOOGLE_MAPS_KEY | facultatif : distance réelle par la route |

Liaison KV facultative mais recommandée : `ANTISCAN` (compteurs anti-scan).

Compte de service Google : console.cloud.google.com → créer un projet → activer « Google Sheets API » → Comptes de service → créer → Clés → JSON. Partager le Sheet avec l'e-mail du compte de service en « Éditeur ».

Saisie d'adresses : `CONFIG.googleKey` dans index.html (clé Google « Places API (New) » limitée au nom de domaine du site). Vide = Base Adresse Nationale (gratuite, sans les noms d'hôtels ni Monaco, Monaco étant ajouté à la main).


## Calculette interne /cotation (Cloudflare Access)
Variables supplémentaires : ACCESS_TEAM (nom de l'équipe Zero Trust, ex. « azurexpress »), ACCESS_AUD (Application Audience tag de l'application Access), ADMIN_EMAIL (e-mail(s) autorisé(s)), SUMUP_API_KEY, SUMUP_MERCHANT_CODE.
Application Access à protéger : `/cotation*`, `/api/cote*`, `/api/sumup*`.

### Brouillon Gmail depuis /cotation
`functions/api/cote-mail.js` dépose le devis en brouillon dans jeveuxuncoursier@gmail.com (bouton Mail). Variables : GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN (portée `https://www.googleapis.com/auth/gmail.compose`, jeton obtenu avec l'OAuth Playground), GMAIL_FROM facultatif. Sans elles, le bouton ouvre un brouillon Gmail dans le navigateur. Chemin couvert par l'application Access `/api/cote*`.
