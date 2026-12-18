# Suivi Vinyles

Application web (installable sur téléphone et ordinateur) pour suivre sa collection de vinyles et sa wishlist.

## Fonctionnalités

- **Collection et Wishlist**, synchronisées entre appareils via Supabase (connexion par lien e-mail).
- **Ajout manuel** : on saisit artiste et album, l'appli propose les pochettes trouvées sur MusicBrainz / Cover Art Archive, on choisit la bonne avant d'ajouter.
- **Scan du code-barres** en boutique (caméra du téléphone, ou saisie du code) : pressage exact via Discogs (année, label, couleur du vinyle, édition limitée, prix, note de rareté), puis ajout en un geste à la wishlist ou à la collection. Alerte si on possède déjà l'album.
- **Recherche** façon Spotify (artiste, album, label, année ; insensible aux accents) et **page artiste**.
- **Tri par genre** (puces Jazz, Emo, Country…), genre déduit automatiquement.
- « Je l'ai acheté » : passe un vinyle de la wishlist à la collection.
- Export / import JSON de sauvegarde.

## Configuration

- `config.js` : URL du projet Supabase et clé publishable (publique par conception, la sécurité vient des règles RLS de `supabase.sql`).
- Jeton Discogs : à coller dans **Réglages** de l'appli (généré sur discogs.com/settings/developers). Il n'est jamais écrit dans le code.

## Tests

```
npm i -g playwright   # une fois
node tests/e2e.cjs 3  # 3 passes complètes de tous les tests
```

MusicBrainz répond avec de vraies réponses enregistrées dans `tests/fixtures/mb` (`LIVE_MB=1 node tests/e2e.cjs 3` pour interroger le vrai service) ; Discogs est simulé avec des réponses dans `tests/fixtures` (l'API exige un jeton). Le scan caméra est testé avec une vidéo factice d'un code-barres.

## Sources de données

- [MusicBrainz](https://musicbrainz.org) et [Cover Art Archive](https://coverartarchive.org) : gratuits, sans clé.
- [Discogs API](https://www.discogs.com/developers) : gratuite avec un jeton personnel.
