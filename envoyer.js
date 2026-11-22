// ===== PROGRAMME DES NOTIFICATIONS =====
// Dépôt PUBLIC : aucun prénom, aucun secret, et rien de privé dans le journal (console).

const FUSEAU = "Europe/Zurich"; // toutes les heures sont celles de la Suisse
const HEURE_VEILLE = 19; // rappel de la veille à partir de 19 h
const HEURE_COURSES = 17; // rappel des courses à partir de 17 h
const MINUTES_AVANT = 75; // rappel quand un rendez-vous commence dans 75 minutes ou moins
const MARGE_MS = 10000; // 10 secondes de marge pour les fiches en train d'être enregistrées
const JETONS_MORTS = [ // erreurs qui veulent dire « ce téléphone n'existe plus »
  "messaging/registration-token-not-registered", // app désinstallée ou notifications retirées
  "messaging/invalid-registration-token", // adresse de notification mal formée
]; // fin de la liste

export function momentSuisse(instant) { // donne la date et l'heure en Suisse
  const format = new Intl.DateTimeFormat("en-GB", { // prépare un découpage de la date
    timeZone: FUSEAU, hourCycle: "h23", // heure suisse, de 0 à 23
    year: "numeric", month: "2-digit", day: "2-digit", // année, mois, jour
    hour: "2-digit", minute: "2-digit", // heure et minutes
  }); // fin du format
  const p = Object.fromEntries(format.formatToParts(instant).map((x) => [x.type, x.value])); // range chaque morceau par nom
  const date = `${p.year}-${p.month}-${p.day}`; // date au format de la base
  const demain = new Date(Date.parse(`${date}T12:00Z`) + 86400000).toISOString().slice(0, 10); // date du lendemain
  return { date, demain, heure: Number(p.hour), horloge: `${date}T${p.hour}:${p.minute}Z` }; // renvoie le tout
} // fin de la fonction

function minutesAvant(rdv, moment) { // compte les minutes avant un rendez-vous
  return (Date.parse(`${rdv.date}T${rdv.heure}Z`) - Date.parse(moment.horloge)) / 60000; // écart entre deux heures suisses
} // fin de la fonction

function court(texte, maximum = 120) { // raccourcit un texte (une notification est limitée en taille)
  return String(texte ?? "").slice(0, maximum); // garde le début du texte
} // fin de la fonction

function concerne(telephone, rdv) { // dit si un téléphone doit recevoir le rappel d'un rendez-vous
  return rdv.pourQui === "famille" || telephone.profil === "maman" || telephone.profil === rdv.pourQui; // famille = tous, sinon la personne + maman
} // fin de la fonction

function decrire(rdv) { // écrit un rendez-vous sur une ligne
  const lieu = rdv.lieu ? `, ${court(rdv.lieu)}` : ""; // ajoute le lieu s'il existe
  const amener = rdv.aAmener ? " (à amener)" : ""; // signale s'il faut amener la personne
  return `${rdv.heure} ${court(rdv.titre)}${lieu}${amener}`; // assemble la ligne
} // fin de la fonction

async function envoyer(c, envois) { // envoie une liste de { telephone, titre, corps, groupe }
  let reussis = 0; // nombre d'envois réussis
  let echecs = 0; // nombre d'envois à réessayer
  for (let i = 0; i < envois.length; i += 500) { // Firebase accepte 500 messages à la fois
    const paquet = envois.slice(i, i + 500); // prend le paquet suivant
    const resultat = await c.messagerie.sendEach(paquet.map((e) => ({ // transforme et envoie chaque message
      token: e.telephone.id, // adresse du téléphone
      data: { titre: court(e.titre), corps: court(e.corps, 800), groupe: e.groupe }, // contenu lu par sw.js
      webpush: { headers: { Urgency: "high", TTL: "14400" } }, // envoi urgent, abandonné après 4 heures
    }))); // fin de l'envoi
    for (const [j, reponse] of resultat.responses.entries()) { // regarde la réponse de chaque téléphone
      if (reponse.success) { // si l'envoi a réussi
        reussis += 1; // on le compte
      } else if (JETONS_MORTS.includes(reponse.error?.code)) { // si le téléphone n'existe plus
        await c.db.collection("jetons").doc(paquet[j].telephone.id).delete(); // on supprime son jeton
      } else { // pour toute autre erreur
        echecs += 1; // on la compte
        console.error("Envoi refusé, code :", reponse.error?.code); // on affiche seulement le code
      } // fin du test
    } // fin des réponses
  } // fin des paquets
  if (envois.length) console.log(`Envois réussis : ${reussis}, échecs : ${echecs}`); // journal sans donnée privée
  if (!reussis && echecs) throw new Error("aucun envoi réussi"); // tout a échoué : on réessaiera au prochain passage
} // fin de la fonction

async function lire(requete) { // lit des fiches dans Firestore
  return (await requete.get()).docs.map((d) => ({ ...d.data(), id: d.id })); // renvoie les fiches avec leur identifiant
} // fin de la fonction

async function nouveautes(c) { // notification 1 : nouvel ajout
  const depuis = c.etat.derniereVerif; // fin de la vérification précédente
  const jusqua = new Date(c.maintenant.getTime() - MARGE_MS); // fin de la vérification actuelle
  const ajouts = []; // tout ce qui vient d'être ajouté
  for (const classeur of depuis ? ["rendezvous", "courses"] : []) { // les deux classeurs (aucun au tout premier passage)
    const requete = c.db.collection(classeur).where("creeLe", ">", depuis).where("creeLe", "<=", jusqua); // seulement les nouvelles fiches
    ajouts.push(...(await lire(requete)).map((fiche) => ({ ...fiche, classeur }))); // les ajoute à la liste
  } // fin des classeurs
  const envois = []; // messages à envoyer
  for (const auteur of new Set(ajouts.map((a) => a.ajoutePar))) { // pour chaque personne qui a ajouté
    const siens = ajouts.filter((a) => a.ajoutePar === auteur); // ses ajouts
    const nom = c.telephones.find((t) => t.profil === auteur)?.nom ?? "Quelqu’un"; // son prénom, lu dans la base
    const lignes = siens.map((a) => (a.classeur === "courses" // une ligne par ajout
      ? `À acheter : ${court(a.article)}` // texte pour un article
      : `${String(a.date).split("-").reverse().slice(0, 2).join(".")} à ${decrire(a)}`)); // texte pour un rendez-vous
    const quoi = siens[0].classeur === "courses" ? "un article" : "un rendez-vous"; // type du premier ajout
    const titre = siens.length > 1 ? `${nom} a fait ${siens.length} ajouts` : `${nom} a ajouté ${quoi}`; // titre du message
    for (const telephone of c.telephones.filter((t) => t.profil !== auteur)) { // tous les téléphones sauf les siens
      envois.push({ telephone, titre, corps: lignes.join("\n"), groupe: `nouveau-${siens[0].id}` }); // prépare le message
    } // fin des téléphones
  } // fin des personnes
  await envoyer(c, envois); // envoie les messages
  await c.refEtat.set({ derniereVerif: jusqua }, { merge: true }); // retient jusqu'où on a vérifié
} // fin de la notification 1

async function veille(c) { // notification 2 : rappel de la veille
  const { date, demain, heure } = c.moment; // date et heure actuelles
  if (heure < HEURE_VEILLE || c.etat.veilleLe === date) return; // trop tôt ou déjà fait aujourd'hui
  const rdvs = await lire(c.db.collection("rendezvous").where("date", "==", demain)); // rendez-vous de demain
  rdvs.sort((a, b) => String(a.heure).localeCompare(String(b.heure))); // triés par heure
  const envois = []; // messages à envoyer
  for (const telephone of c.telephones) { // pour chaque téléphone
    const siens = rdvs.filter((rdv) => concerne(telephone, rdv)); // les rendez-vous qui le concernent
    if (!siens.length) continue; // aucun : téléphone suivant
    envois.push({ telephone, titre: "Demain", corps: siens.map(decrire).join("\n"), groupe: `veille-${demain}` }); // un seul message qui résume
  } // fin des téléphones
  await envoyer(c, envois); // envoie les messages
  await c.refEtat.set({ veilleLe: date }, { merge: true }); // retient que c'est fait
} // fin de la notification 2

async function uneHeureAvant(c) { // notification 3 : rappel environ 1 h avant
  const { date, demain } = c.moment; // aujourd'hui et demain (pour les rendez-vous après minuit)
  const rdvs = await lire(c.db.collection("rendezvous").where("date", "in", [date, demain])); // rendez-vous proches
  for (const rdv of rdvs) { // pour chaque rendez-vous
    const reste = minutesAvant(rdv, c.moment); // minutes restantes
    const prevu = `${rdv.date} ${rdv.heure}`; // moment prévu du rendez-vous
    if (!(reste >= 0 && reste <= MINUTES_AVANT)) continue; // pas dans les 75 prochaines minutes
    if (rdv.rappel1hEnvoye && rdv.rappel1hPour === prevu) continue; // déjà rappelé pour cette heure précise
    const envois = c.telephones.filter((t) => concerne(t, rdv)).map((telephone) => ({ // un message par téléphone concerné
      telephone, titre: `Bientôt : ${court(rdv.titre)}`, corps: decrire(rdv), groupe: `bientot-${rdv.id}`, // contenu du message
    })); // fin des messages
    await envoyer(c, envois); // envoie les messages
    await c.db.collection("rendezvous").doc(rdv.id).update({ rappel1hEnvoye: true, rappel1hPour: prevu }) // marque le rendez-vous
      .catch((erreur) => { if (erreur.code !== 5) throw erreur; }); // code 5 = supprimé entre-temps, ce n'est pas grave
  } // fin des rendez-vous
} // fin de la notification 3

async function coursesUrgentes(c) { // notification 4 : courses urgentes
  const { date, demain, heure } = c.moment; // date et heure actuelles
  if (heure < HEURE_COURSES || c.etat.coursesLe === date) return; // trop tôt ou déjà fait aujourd'hui
  const restants = await lire(c.db.collection("courses").where("achete", "==", false)); // articles pas encore achetés
  const urgents = restants.filter((a) => a.avantLe && a.avantLe <= demain); // à acheter d'ici demain, ou en retard
  const corps = urgents.map((a) => court(a.article)).join("\n"); // un article par ligne
  const envois = !urgents.length ? [] : c.telephones.map((telephone) => ({ // un message par téléphone, s'il y a des urgences
    telephone, titre: "Courses urgentes", corps, groupe: `courses-${date}`, // contenu du message
  })); // fin des messages
  await envoyer(c, envois); // envoie les messages
  await c.refEtat.set({ coursesLe: date }, { merge: true }); // retient que c'est fait
} // fin de la notification 4

export async function executer({ db, messagerie, maintenant = new Date() }) { // un passage complet du programme
  const refEtat = db.collection("systeme").doc("etat"); // fiche mémoire du programme
  const etat = (await refEtat.get()).data() ?? {}; // son contenu (vide la première fois)
  const telephones = await lire(db.collection("jetons")); // téléphones inscrits
  console.log(`Téléphones inscrits : ${telephones.length}`); // journal sans donnée privée
  const c = { db, messagerie, maintenant, refEtat, etat, telephones, moment: momentSuisse(maintenant) }; // informations communes
  let toutVaBien = true; // deviendra faux en cas de problème
  for (const tache of [nouveautes, uneHeureAvant, veille, coursesUrgentes]) { // les 4 notifications
    try { // on essaie
      await tache(c); // lance la notification
    } catch (erreur) { // en cas de problème
      toutVaBien = false; // on le retient
      console.error(`Échec de ${tache.name}, code :`, erreur.code ?? "inconnu"); // sans bloquer les autres notifications
    } // fin de l'essai
  } // fin des 4 notifications
  return toutVaBien; // dit si tout a fonctionné
} // fin du programme
