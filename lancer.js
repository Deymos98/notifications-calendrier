// ===== DÉMARRAGE SUR GITHUB =====
import { initializeApp, cert } from "firebase-admin/app"; // connexion au projet Firebase
import { getFirestore } from "firebase-admin/firestore"; // accès à la base
import { getMessaging } from "firebase-admin/messaging"; // envoi des notifications
import { executer } from "./envoyer.js"; // notre programme

let app; // future connexion à Firebase
try { // on essaie de lire la clé secrète
  app = initializeApp({ credential: cert(JSON.parse(process.env.COMPTE_SERVICE)) }); // la clé vient du secret GitHub
} catch { // clé absente ou mal copiée (on n'affiche pas l'erreur, elle pourrait contenir la clé)
  console.error("Le secret COMPTE_SERVICE est absent ou mal copié."); // message sans danger
  process.exit(1); // arrêt en échec
} // fin de l'essai

try { // on essaie de faire un passage
  const reussi = await executer({ db: getFirestore(app), messagerie: getMessaging(app) }); // lance les 4 notifications
  if (!reussi) process.exitCode = 1; // croix rouge sur GitHub si l'une a échoué
} catch (erreur) { // base inaccessible
  console.error("Lecture de la base impossible, code :", erreur.code ?? "inconnu"); // seulement le code de l'erreur
  process.exitCode = 1; // croix rouge sur GitHub
} // fin de l'essai
