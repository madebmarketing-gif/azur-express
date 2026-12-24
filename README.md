# Azur Express Delivery

Site vitrine une page : coursier scooter et voiture, Cannes – Monaco.
Réglages dans `index.html` : objet `CONFIG` (numéro WhatsApp, adresse Formspree).

## Commande en ligne : fonctionnement

- L'accueil (index.html) est une phrase à compléter : type, départ, arrivée, moment. Dès que les deux adresses sont choisies, il interroge `/api/quote` et affiche le prix, sans demander de contact. Un seul écran demande ensuite les informations utiles au coursier, puis `/api/checkout`.
- Sans contact, l'anti-scan suit seulement la connexion (`antiscanIp`, plafond « Trajets différents maximum par connexion internet » du Sheet). Demandes : une ligne « Prix vu » par nouveau trajet, puis la ligne de la commande au moment du paiement.
- `functions/api/quote.js` lit les règles dans le Google Sheet « Tarifs et règles » (copie gardée 5 min), détecte les zones, calcule le prix (supplément si la route réelle dépasse la médiane), applique l'anti-scan et note la demande dans l'onglet Demandes. Il renvoie un devis signé : le navigateur ne peut pas modifier le prix.
- `functions/api/checkout.js` vérifie le devis signé et crée le lien de paiement SumUp (débit immédiat). Stripe reste en secours si seules les clés Stripe sont présentes.
- Avant de payer, le client choisit où recevoir sa confirmation (SMS, WhatsApp ou e-mail) : colonne X « Canal » de l'onglet Demandes.
- `functions/api/paiement-webhook.js` relit le paiement chez SumUp, passe la demande à « Payée » et envoie une alerte Telegram (bouton « Voir la course » vers /cotation). `sumup-webhook.js` n'est plus qu'un alias : son adresse est bloquée par Cloudflare Access.
- /cotation affiche les courses en cours (`functions/api/cote-courses.js`) : adresses ouvrant Waze, 5 étapes (paiement validé, en route, récupéré, livré, relance avis). Chaque étape ouvre WhatsApp avec le texte prêt, copie le texte du SMS, ou envoie l'e-mail (Gmail branché) ; le statut et l'heure sont notés dans le Sheet (colonnes B et Y « Suivi »).
- `functions/api/stripe-webhook.js` : ancienne voie Stripe, inutilisée.
- `lib/core.js` contient le calcul et les protections.
- Sans serveur, l'accueil affiche un message avec un lien WhatsApp à la place du prix.

## Page transporteurs (B2B)

- `transporteurs.html` (adresse /transporteurs) : phrase à compléter avec prix HT « dans l'heure » (hors jours ouvrés 8 h – 17 h, premier créneau libre), calendrier (livraison, demi-journée, journée), demande écrite. Aucun téléphone. Limites affichées en scooter : 40 cm et 15 kg.
- « Renvoyer un chauffeur » : heures (aller-retour à 45 km/h + 20 min) x coût horaire réglable, 65 € par défaut (chauffeur en heures sup, véhicule, carburant, structure, d'après le CNR, juin 2026). Affiché seulement quand ce coût dépasse notre prix HT.
- `functions/api/transporteurs.js` : prix (même grille et mêmes majorations que l'accueil), créneaux (10 jours ouvrés, 8 h – 18 h), réservation, demandes écrites, compteur de visites. Les prix demi-journée et journée y sont écrits (`FORFAIT`). Aucun créneau n'est bloqué : deux réservations à la même heure sont possibles.
- **Paiement fermé par défaut.** Variable Cloudflare `TRANSPORTEURS_PAIEMENT` = `oui`, puis nouveau déploiement, pour l'ouvrir, après l'inscription au registre. Fermé, « Réserver » note seulement qui prévenir.
- Réservation payée : ligne dans « Demandes » (statut client « Transporteur »), alerte Telegram, confirmation par e-mail si Gmail est branché (`GMAIL_*`).
- Onglets créés tout seuls au premier usage : « Messages transporteurs » et « Clics transporteurs » (aucun nom, aucune adresse IP). « Rappels transporteurs » ne sert plus.
- Liens à mettre dans les mails : `/transporteurs?m=1`, `?m=2`, `?m=3`. Le même lien pour tous les destinataires : ne jamais y ajouter un identifiant de personne.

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

### Alerte Telegram à chaque course payée
1. Dans Telegram, écrire à @BotFather : `/newbot`, choisir un nom, copier le jeton.
2. Écrire un message au nouveau bot, puis ouvrir `https://api.telegram.org/bot<JETON>/getUpdates` : relever `chat.id`.
3. Cloudflare Pages → Paramètres → Variables et secrets : TELEGRAM_BOT_TOKEN (secret) et TELEGRAM_CHAT_ID, puis redéployer.
Sans ces variables, la course apparaît quand même dans /cotation, sans alerte.

### E-mails de suivi envoyés automatiquement
Avec les variables GMAIL_* (voir plus haut), les étapes d'une course dont le canal est l'e-mail partent directement depuis jeveuxuncoursier@gmail.com. Sans elles, Gmail s'ouvre avec le message prêt.
