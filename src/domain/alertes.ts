// Règles d'alerte (§8, §9.4, §10.3) et circuit de validation (choix de la phase 1).
//
// Principe :
// - en mode PROGRAMMÉ, une règle qui demande un avis médical empêche le manipulateur de valider seul :
//   gravité « bloquant », avis du radiologue AVANT l'injection ;
// - en mode URGENCE, rien ne bloque l'examen (§9.4, §10.4) : la même règle devient « attention » et
//   l'avis du radiologue est demandé APRÈS COUP ; seule la grossesse interdit de clôturer l'examen tant
//   que l'avis n'est pas enregistré (Q24).
// Chaque alerte indique la règle appliquée avec les valeurs du patient, et sa source. Les règles qui
// sont des déductions (le document ne les écrit pas mot pour mot) portent « déduction, à valider ».
// Fonctions pures : la date « maintenant » est passée en argument.

import type { ConfigClinique, Produit, ProtocoleExamen } from '../config/types';
import { DECIMALES as D } from './affichage';
import { ajouterJours, ajouterMois, estDateSeule, finDuJour, heuresEntre, jourLocal, lireDate } from './dates';
import { type PropositionDose, doseGI, proposerDose } from './dose';
import { depasseTolerance, ecartPct } from './ecart';
import { type ResultatDfg, calculerDfg, sousLeSeuil } from './egfr';
import { type Hydratation, hydratation } from './hydratation';
import { type PropositionInjection, proposerInjection } from './injection';
import { comparer, estPositif, fr, frFixe, position } from './nombres';
import type { Sexe } from './types';
import { creatinineDepuisCockcroft } from './clairance';
import casProfesseur from '../config/cas-professeur.json';

export type Mode = 'urgence' | 'programme';
export type Voie = 'veineuse' | 'arterielle_premier_passage' | 'arterielle_second_passage';
export type SitePonction = 'pli_du_coude' | 'avant_bras' | 'main_poignet';
export type Gravite = 'bloquant' | 'attention' | 'info';

/** Oui / non / non renseigné. */
type OuiNon = boolean | null;

export interface DossierExamen {
  /** Les dossiers créés avec le nouveau parcours n'utilisent pas de protocole pédiatrique automatique. */
  parcoursActualise?: boolean;
  protocole?: ProtocoleExamen;
  mode: Mode;
  /** Date et heure de l'analyse (ISO). */
  maintenant: string;
  patient: { ageAns: number | null; poidsKg: number | null; tailleCm: number | null; sexe: Sexe | null };
  poidsEstime?: boolean;
  creatinine: {
    /** Dans l'unité du laboratoire (configuration). */
    valeur: number | null;
    /** Saisie informative en mL/min ; nom historique conservé pour les dossiers enregistrés. */
    clairanceCockcroft?: number | null;
    /** Confirmation que la clairance a été calculée avec Cockcroft-Gault et les mêmes données. */
    clairanceCompatibleCockcroft?: boolean;
    /** AAAA-MM-JJ (jour du dosage) ou date-heure ISO. */
    dateDosage: string | null;
    /** Patient hospitalisé ou pathologie aiguë : validité du dosage plus courte (§8.1). */
    patientAigu: boolean;
    /** Le manipulateur a confirmé une valeur jugée invraisemblable (Q19). */
    confirmeeMalgreInvraisemblance: boolean;
  };
  voie: Voie;
  antecedents: {
    reactionContraste: OuiNon;
    asthme: OuiNon;
    maladieCardiaqueSevere: OuiNon;
    autresAllergies: OuiNon;
    thyroide: OuiNon;
    insuffisanceCardiaque: OuiNon;
    /** Pathologie rénale connue ou possible, HTA ou diabète (§8.1 : indication du dosage). */
    pathologieRenaleHtaDiabete: OuiNon;
    insuffisanceRenaleAigue: OuiNon;
    dialyse: OuiNon;
    metformine: OuiNon;
    grossessePossible: OuiNon;
    /** Saisie et affichée, sans alerte (Q25). */
    anticoagulation: OuiNon;
    /** Absent des anciens dossiers. */
    betabloquant?: OuiNon;
    antecedentRenal?: OuiNon;
    hta?: OuiNon;
    diabete?: OuiNon;
  };
  autresTraitements?: string;
  /** Réponses « inconnu » explicitement confirmées, distinctes d'un champ laissé vide. */
  antecedentsInconnus?: string[];
  /** Dernière injection de contraste iodé (AAAA-MM-JJ si l'heure est inconnue, sinon date-heure ISO). */
  dernierContraste: string | null;
  contrasteRecent?: OuiNon;
  /** Produit auquel une allergie est confirmée par bilan allergologique (cas de test 8). */
  reactionConfirmeeProduitId?: string | null;
  produitId: string;
  produitAutre?: Produit | null;
  calibre: string | null;
  /** Site de ponction (§10.1 « état de la voie veineuse ») ; facultatif. */
  sitePonction: SitePonction | null;
  veinesFragiles: boolean;
  /** Ce que choisit le manipulateur avant l'injection (absent tant qu'il garde la proposition). */
  choix: { volumeMl: number; debitMlS: number } | null;
  /** Ce qui a réellement été injecté (après l'injection). */
  injecte: { volumeMl: number } | null;
}

export const CODES_ALERTE = [
  'AGE_MANQUANT',
  'POIDS_MANQUANT',
  'POIDS_HORS_PLAGE',
  'PLAGE_POIDS_NON_CONFIGUREE',
  'PRODUIT_INCONNU',
  'DOSE_PEDIATRIQUE_NON_CONFIGUREE',
  'PLAFOND_PEDIATRIQUE_NON_CONFIGURE',
  'PLAFOND_PEDIATRIQUE_APPLIQUE',
  'DOSE_PEDIATRIQUE_HORS_FOURCHETTE',
  'PROTOCOLE_PEDIATRIQUE',
  'VOLUME_AU_DESSUS',
  'VOLUME_EN_DESSOUS',
  'REACTION_ANTERIEURE',
  'ALLERGIE_NON_RENSEIGNEE',
  'HYPERSENSIBILITE_AUTRE',
  'GROSSESSE_POSSIBLE',
  'GROSSESSE_NON_RENSEIGNEE',
  'THYROIDE',
  'BETABLOQUANT',
  'BETABLOQUANT_NON_RENSEIGNE',
  'CONCENTRATION_INSUFFISANTE',
  'PRODUIT_AUTRE',
  'ANTECEDENT_SECURITE_INCONNU',
  'CONTRASTE_NON_RENSEIGNE',
  'SITE_NON_RENSEIGNE',
  'RISQUE_RENAL',
  'FONCTION_RENALE_NON_EVALUEE',
  'DOSAGE_A_PROPOSER',
  'DOSAGE_NON_REQUIS',
  'CREATININE_PERIMEE',
  'DATE_DOSAGE_ABSENTE',
  'DATE_DOSAGE_INVALIDE',
  'DATE_DOSAGE_FUTURE',
  'CREATININE_INVALIDE',
  'CREATININE_INVRAISEMBLABLE',
  'CREATININE_CONFIRMEE',
  'CREATININE_ESTIMEE_ELEVEE',
  'CLAIRANCE_METFORMINE_PRECAUTION',
  'VRAISEMBLANCE_NON_CONFIGUREE',
  'SEXE_MANQUANT',
  'SCHWARTZ_HORS_VALIDATION',
  'HYDRATATION_A_ADAPTER',
  'METFORMINE_ARRET',
  'METFORMINE_POURSUIVRE',
  'METFORMINE_DFG_INCONNU',
  'DELAI_INSUFFISANT',
  'DELAI_A_VERIFIER',
  'DATE_INJECTION_INVALIDE',
  'DATE_INJECTION_FUTURE',
  'CAPACITE_CATHETER_INCONNUE',
  'DEBIT_SUPERIEUR_CATHETER',
  'DEBIT_SUPERIEUR_VEINES_FRAGILES',
  'DEBIT_HORS_FOURCHETTE',
  'VEINES_FRAGILES',
  'PONCTION_MAIN_POIGNET',
  'CHOIX_INVALIDE',
  'VOLUME_INJECTE_INVALIDE',
  'ECART_CHOIX',
  'ECART_SANS_PROPOSITION',
  'ECART_INJECTION',
  'CONTRE_INDICATION_PRODUIT',
  'CLAIRANCE_BASSE',
  'DIALYSE_PAS_DE_CONTRE_INDICATION',
] as const;
export type CodeAlerte = (typeof CODES_ALERTE)[number];

export interface Alerte {
  code: CodeAlerte;
  gravite: Gravite;
  titre: string;
  message: string;
  /** La règle appliquée, avec les valeurs du patient (ex. « eDFG 28,3 < 30 (voie veineuse) »). */
  regle: string;
  source: string;
  /** Avis du radiologue requis : avant l'injection (programmé) ou après coup (urgence). */
  radiologue: 'avant_injection' | 'apres_coup' | null;
  /** L'examen ne peut pas être clôturé tant que l'avis n'est pas enregistré (grossesse, Q24). */
  clotureSansAvisInterdite: boolean;
}

export type Verdict = 'possible' | 'precaution' | 'contre_indiquee';

/** Alertes qui font passer le résultat à « injection possible avec précaution ». */
const CODES_PRECAUTION: CodeAlerte[] = [
  'REACTION_ANTERIEURE', 'ALLERGIE_NON_RENSEIGNEE', 'GROSSESSE_POSSIBLE', 'GROSSESSE_NON_RENSEIGNEE', 'THYROIDE', 'BETABLOQUANT',
  'RISQUE_RENAL', 'CLAIRANCE_BASSE', 'CLAIRANCE_METFORMINE_PRECAUTION', 'METFORMINE_ARRET', 'HYDRATATION_A_ADAPTER',
  'FONCTION_RENALE_NON_EVALUEE', 'CREATININE_INVRAISEMBLABLE', 'DELAI_INSUFFISANT', 'DELAI_A_VERIFIER',
];

export interface Analyse {
  /** Résultat global sur l'injection. */
  verdict: Verdict;
  dfg: ResultatDfg;
  /** Estimation indicative dérivée de Cockcroft-Gault, distincte du DFGe sur dosage. */
  dfgIndirect?: ResultatDfg | null;
  /** eDFG utilisable pour les décisions : calculé, et créatinine vraisemblable ou confirmée. */
  dfgFiable: boolean;
  dose: PropositionDose;
  injection: PropositionInjection | null;
  /** Proposée quand le patient est à risque rénal (§8.1). */
  hydratation: Hydratation | null;
  patientARisqueRenal: boolean;
  /** Définition provisoire issue des règles R01, R02, R05, R08, R09, R10 et R15. */
  patientARisqueProvisoire: boolean;
  alertes: Alerte[];
  exigences: {
    /** Au moins une alerte « bloquant » : le manipulateur ne peut pas valider seul (programmé uniquement). */
    validationManipulateurBloquee: boolean;
    radiologueAvantInjection: boolean;
    radiologueApresCoup: boolean;
    clotureBloquee: boolean;
  };
}

/** Ordre d'affichage : de la plus grave à la moins grave. */
const ORDRE: Gravite[] = ['bloquant', 'attention', 'info'];
const VOIES: Record<Voie, string> = {
  veineuse: 'voie veineuse',
  arterielle_premier_passage: 'voie artérielle de premier passage',
  arterielle_second_passage: 'voie artérielle de second passage',
};
const DEDUCTION = 'déduction, à valider';

/** Analyse complète d'un examen : calculs, alertes et validations requises. */
export function analyser(d: DossierExamen, config: ConfigClinique): Analyse {
  const maintenant = lireDate(d.maintenant);
  // Erreur de programmation (l'heure vient de l'horloge de l'appareil) : on refuse explicitement.
  if (maintenant === null) throw new RangeError(`Date d'analyse invalide : « ${d.maintenant} ».`);

  const alertes: Alerte[] = [];
  const urgence = d.mode === 'urgence';
  const a = d.antecedents;
  const p = d.patient;

  /** Alerte simple, sans avis du radiologue. */
  const ajouter = (code: CodeAlerte, gravite: Gravite, titre: string, message: string, regle: string, source: string) =>
    alertes.push({ code, gravite, titre, message, regle, source, radiologue: null, clotureSansAvisInterdite: false });

  /** Avis médical requis : bloquant en programmé, après coup en urgence. */
  const avisRequis = (code: CodeAlerte, titre: string, message: string, regle: string, source: string, clotureInterdite = false) =>
    alertes.push({
      code,
      gravite: urgence || (d.parcoursActualise && (code === 'RISQUE_RENAL' || code === 'CLAIRANCE_BASSE' || code === 'THYROIDE')) ? 'attention' : 'bloquant',
      titre,
      message: urgence ? `${message} Urgence : ne pas retarder l'examen, avis du radiologue à enregistrer après coup.` : message,
      regle,
      source,
      radiologue: urgence ? 'apres_coup' : 'avant_injection',
      clotureSansAvisInterdite: urgence && clotureInterdite,
    });

  /** Avis du radiologue après coup, quel que soit le mode, sans bloquer (écart d'injection, volume au-delà). */
  const avisApresCoup = (code: CodeAlerte, titre: string, message: string, regle: string, source: string) =>
    alertes.push({ code, gravite: 'attention', titre, message, regle, source, radiologue: 'apres_coup', clotureSansAvisInterdite: false });

  /** Donnée indispensable manquante : bloque la validation en programmé, jamais l'examen en urgence. */
  const manquant = (code: CodeAlerte, titre: string, message: string, regle: string, source: string) =>
    ajouter(code, urgence ? 'attention' : 'bloquant', titre, message, regle, source);

  // ---------- Calculs ----------
  const dfg = calculerDfg({ ageAns: p.ageAns, sexe: p.sexe, tailleCm: p.tailleCm, creatinine: d.creatinine.valeur }, config);
  const creatinineEstimee = d.creatinine.clairanceCompatibleCockcroft ? creatinineDepuisCockcroft({ clairance: d.creatinine.clairanceCockcroft ?? null, ageAns: p.ageAns, poidsKg: p.poidsKg, sexe: p.sexe, ageAdulteAns: config.patient.ageAdulteAns.valeur! }) : null;
  const unite = config.creatinine.uniteLaboratoire.valeur;
  const estimeeMgDl = creatinineEstimee === null ? null : creatinineEstimee / config.creatinine.umolLParMgDl.valeur!;
  const estimeeUniteLabo = estimeeMgDl === null ? null : unite === 'umol_L' ? creatinineEstimee : unite === 'mg_L' ? estimeeMgDl * config.creatinine.mgLParMgDl.valeur! : estimeeMgDl;
  const dfgIndirect = d.creatinine.valeur === null && estimeeUniteLabo !== null
    ? calculerDfg({ ageAns: p.ageAns, sexe: p.sexe, tailleCm: p.tailleCm, creatinine: estimeeUniteLabo }, config) : null;
  const seuilEstime = config.creatinine.seuilEstimeAlerteUmolL?.valeur ?? null;
  if (creatinineEstimee !== null && seuilEstime !== null && creatinineEstimee >= seuilEstime) {
    avisApresCoup('CREATININE_ESTIMEE_ELEVEE', 'Créatinine estimée élevée — alerte non bloquante',
      'Estimation issue de la clairance, non équivalente à un dosage. Vérifier avec le radiologue et le laboratoire ; elle ne remplace pas le DFGe.',
      `Estimation ${fr(creatinineEstimee, D.creatinineMgDl)} µmol/L ≥ seuil ${fr(seuilEstime, D.creatinineMgDl)} µmol/L`,
      config.creatinine.seuilEstimeAlerteUmolL?.origine ?? 'Seuil du service à valider');
  }
  const dose = proposerDose({ ageAns: p.ageAns, poidsKg: p.poidsKg, produitId: d.produitId, produitAutre: d.produitAutre, sansPropositionPediatrique: d.parcoursActualise === true, protocole: d.protocole }, config);
  // Le volume et le débit choisis sont contrôlés séparément : un débit invalide ne doit pas masquer
  // un écart sur le volume (vérification n° 2).
  const volumeChoisi = d.choix !== null && estPositif(d.choix.volumeMl) ? d.choix.volumeMl : null;
  const debitChoisi = d.choix !== null && estPositif(d.choix.debitMlS) ? d.choix.debitMlS : null;
  const volumeInjecte = d.injecte !== null && estPositif(d.injecte.volumeMl) ? d.injecte.volumeMl : null;
  const injection = dose.calculee
    ? proposerInjection({ volumeMl: volumeChoisi ?? dose.volumeMl, calibre: d.calibre, veinesFragiles: d.veinesFragiles, protocole: d.protocole }, config)
    : null;

  // ---------- Données du patient (§9.4, §10.2) ----------
  if (d.produitId === 'autre') {
    ajouter('PRODUIT_AUTRE', 'attention', 'Autre produit saisi', 'Vérifier le nom et la concentration du produit avant l’injection.', 'Produit saisi manuellement', 'Réponses de l’équipe §11.2');
  }
  if (!dose.calculee) {
    const raisons: Record<typeof dose.raison, [CodeAlerte, string, string]> = {
      age_absent: ['AGE_MANQUANT', 'Âge manquant', "L'âge est nécessaire pour choisir la dose (adulte ou pédiatrique) et la formule de l'eDFG."],
      age_invalide: ['AGE_MANQUANT', 'Âge invalide', "L'âge saisi n'est pas valide."],
      poids_absent: ['POIDS_MANQUANT', 'Poids manquant', 'Le poids est nécessaire au calcul de la dose.'],
      poids_invalide: ['POIDS_MANQUANT', 'Poids invalide', "Le poids saisi n'est pas valide."],
      produit_inconnu: ['PRODUIT_INCONNU', 'Produit inconnu', "Le produit choisi n'est pas dans la configuration."],
      protocole_incomplet: ['DOSE_PEDIATRIQUE_NON_CONFIGUREE', 'Protocole incomplet', 'Le volume doit être défini avec le radiologue.'],
      dose_pediatrique_non_configuree: [
        'DOSE_PEDIATRIQUE_NON_CONFIGUREE',
        'Dose pédiatrique non configurée',
        "Aucune dose pédiatrique (mgI/kg) n'est configurée : dose à décider par le radiologue.",
      ],
    };
    const [code, titre, message] = raisons[dose.raison];
    if (d.parcoursActualise && dose.raison === 'dose_pediatrique_non_configuree') {
      avisRequis(code, titre, 'Protocole pédiatrique non validé : volume et débit à définir avec le radiologue.', 'Protocole pédiatrique à valider', 'Décision de l’équipe — protocole pédiatrique à valider');
    } else manquant(code, titre, `${message} Aucune dose n'est proposée.`, 'Dose non calculable', '§9.4, §10.1');
  }

  const plagePoids = config.patient.poidsValideKg.valeur;
  if (estPositif(p.poidsKg)) {
    if (plagePoids !== null && position(p.poidsKg, plagePoids) !== 'dans') {
      ajouter('POIDS_HORS_PLAGE', 'attention', 'Poids hors plage', 'Vérifier le poids saisi.',
        `${fr(p.poidsKg, D.poidsKg)} kg hors de ${plagePoids.min} – ${plagePoids.max} kg`, '§10.3');
    }
  }

  // ---------- Dose et volume (§7.3, §10.2) ----------
  const produitChoisi = d.produitId === 'autre' ? d.produitAutre : config.produits.valeur?.find((x) => x.id === d.produitId);
  if (d.protocole && produitChoisi && estPositif(produitChoisi.concentrationMgIParMl) && produitChoisi.concentrationMgIParMl < d.protocole.concentrationMinMgIMl) {
    ajouter('CONCENTRATION_INSUFFISANTE', 'attention', 'Concentration insuffisante',
      `Le protocole demande au moins ${d.protocole.concentrationMinMgIMl} mgI/mL.`,
      `${produitChoisi.concentrationMgIParMl} mgI/mL < ${d.protocole.concentrationMinMgIMl} mgI/mL`, 'Spécification finale R14 — protocole à valider');
  }
  if (dose.calculee) {
    const vol = d.protocole ? d.protocole.volumeMl : config.protocoleAvc.volumeMl.valeur!;
    // Volume retenu : le choix du manipulateur s'il existe, sinon la proposition.
    const retenu = volumeChoisi ?? dose.volumeMl;
    if (vol && dose.categorie === 'adulte' && position(retenu, vol) === 'au_dessus') {
      // Décision après la partie 1 : alerte sans blocage ; le dépassement passe par le radiologue comme un écart.
      avisApresCoup('VOLUME_AU_DESSUS', 'Volume au-delà du protocole',
        `${fr(retenu, D.volumeMl)} mL dépassent le plafond de volume adulte : envisager de limiter le volume ou un produit plus concentré. Si le volume est maintenu, validation par le radiologue.`,
        `${fr(retenu, D.volumeMl)} mL > ${vol.max} mL`, '§7.2, §7.3 étape 6, §10.2');
    } else if (vol && volumeChoisi === null && dose.positionVolume === 'en_dessous') {
      ajouter('VOLUME_EN_DESSOUS', 'info', 'Volume sous la fourchette du protocole', 'Volume inférieur à la fourchette courante.',
        `${fr(dose.volumeMl, D.volumeMl)} mL < ${vol.min} mL`, `§7.2 (${DEDUCTION})`);
    }
    const ped = dose.pediatrie;
    if (ped) {
      ajouter('PROTOCOLE_PEDIATRIQUE', 'info', 'Protocole pédiatrique',
        "Dose au poids avec plafond ; veine souvent difficile ; l'enfant peut ne pas signaler une douleur : surveiller l'extravasation.",
        `Âge < ${config.patient.ageAdulteAns.valeur} ans`, '§8');
      if (ped.plafondNonConfigure) {
        ajouter('PLAFOND_PEDIATRIQUE_NON_CONFIGURE', 'attention', 'Plafond pédiatrique non configuré',
          'Aucun plafond appliqué : vérifier la dose.', 'dose.plafondPediatriqueGI vide', '§7.3, Q12');
      } else if (ped.plafonne) {
        ajouter('PLAFOND_PEDIATRIQUE_APPLIQUE', 'info', 'Plafond pédiatrique appliqué',
          `Dose au poids ${fr(ped.doseAuPoidsGI, D.doseGI)} gI ramenée au plafond.`,
          `${fr(ped.doseAuPoidsGI, D.doseGI)} gI > ${config.dose.plafondPediatriqueGI.valeur} gI`, '§7.3');
      }
      if (ped.positionMlParKg !== 'dans') {
        const f = config.dose.pediatrieFourchetteMlParKg.valeur!;
        ajouter('DOSE_PEDIATRIQUE_HORS_FOURCHETTE', 'info', 'Dose pédiatrique hors des valeurs publiées',
          'La dose configurée sort de la fourchette publiée pour ce produit.',
          `${fr(ped.mlParKg, D.coefficient)} mL/kg hors de ${f.min} – ${f.max} mL/kg`, '§7.3');
      }
    }
  }

  // ---------- Hypersensibilité (§8, §10.3) ----------
  if (d.reactionConfirmeeProduitId && d.reactionConfirmeeProduitId === d.produitId) {
    // Bloquant même en urgence ; une prémédication ne lève pas la contre-indication (cas 8 et 8b).
    alertes.push({
      code: 'CONTRE_INDICATION_PRODUIT', gravite: 'bloquant', titre: 'Injection contre-indiquée avec ce produit',
      message: "Allergie confirmée à ce produit : ne pas l'injecter. La prémédication n'empêche pas les réactions graves. Avis du radiologue : autre produit ou autre examen.",
      regle: 'Allergie confirmée au produit choisi', source: 'Cas de test 8 et 8b (CONTRAST QUEST)',
      radiologue: 'avant_injection', clotureSansAvisInterdite: false,
    });
  } else if (a.reactionContraste === true) {
    avisRequis('REACTION_ANTERIEURE', 'Réaction antérieure à un contraste',
      'Avis médical, produit différent, prémédication selon protocole ; matériel de réanimation prêt.',
      'Réaction antérieure : risque environ 5 fois plus élevé', '§8, §10.3');
  } else if (a.reactionContraste === null) {
    if (d.antecedentsInconnus?.includes('reactionContraste')) ajouter('ALLERGIE_NON_RENSEIGNEE', 'attention', 'Réaction antérieure inconnue', 'Réponse inconnue confirmée : tenir compte de cette incertitude.', 'Réponse inconnue', 'Spécification finale R13');
    else manquant('ALLERGIE_NON_RENSEIGNEE', 'Allergie non renseignée', 'Rechercher une réaction antérieure à un contraste iodé.',
      'Donnée minimale de l’urgence', '§8, §9.4');
  }
  const autres = [
    a.asthme && 'asthme',
    a.maladieCardiaqueSevere && 'maladie cardiaque sévère',
    a.autresAllergies && 'autres allergies',
  ].filter(Boolean);
  if (autres.length > 0) {
    ajouter('HYPERSENSIBILITE_AUTRE', 'info', "Facteur de risque d'hypersensibilité",
      "Matériel de réanimation prêt ; prémédication si indiquée. Une allergie aux fruits de mer n'est pas une contre-indication.", `Facteur(s) : ${autres.join(', ')}`, '§8');
  }

  // ---------- Grossesse (§8, §10.3, Q24) et thyroïde ----------
  if (a.grossessePossible === true) {
    avisRequis('GROSSESSE_POSSIBLE', 'Grossesse possible',
      'Validation automatique impossible : avis du radiologue. Si injection après 12 SA, prévenir l’équipe pédiatrique (thyroïde du nouveau-né).' + (!d.protocole || d.protocole.id === 'perfusion' ? ' Perfusion cérébrale : fœtus hors du faisceau, dose très faible ; décision médicale.' : ''),
      'Grossesse possible', '§8, §10.3', true);
  } else if (a.grossessePossible === null && p.sexe !== 'M') {
    if (d.antecedentsInconnus?.includes('grossessePossible')) ajouter('GROSSESSE_NON_RENSEIGNEE', 'attention', 'Grossesse inconnue', 'Réponse inconnue confirmée : tenir compte de cette incertitude.', 'Réponse inconnue', 'Spécification finale R13');
    else manquant('GROSSESSE_NON_RENSEIGNEE', 'Grossesse non renseignée', 'Dépister systématiquement une grossesse possible.',
      'Donnée minimale de l’urgence', '§8, §9.4');
  }
  if (a.thyroide === true) {
    avisRequis('THYROIDE', 'Antécédent thyroïdien', 'Avis médical (Basedow, goitre nodulaire, hyperthyroïdie, iode radioactif prévu).',
      'Thyroïde à risque', '§8, §10.3');
  }
  if (a.betabloquant === true) {
    ajouter('BETABLOQUANT', 'attention', 'Traitement bêtabloquant — règle à valider',
      'Ne pas arrêter le traitement. Prévenir l’équipe ; matériel de réanimation et glucagon prêts, surveillance après injection.' +
        (a.asthme === true ? ' Asthme associé : avis médical.' : ''),
      a.asthme === true ? 'Bêtabloquant et asthme' : 'Bêtabloquant', 'Spécification finale R15 — à valider');
  } else if (a.betabloquant === null) {
    ajouter('BETABLOQUANT_NON_RENSEIGNE', 'attention', d.antecedentsInconnus?.includes('betabloquant') ? 'Bêtabloquant inconnu' : 'Bêtabloquant non renseigné',
      'Renseigner le traitement bêtabloquant ou confirmer qu’il est inconnu.', 'Traitement non renseigné', 'Spécification finale R13, R15 — à valider');
  }
  if (d.parcoursActualise) {
    for (const [cle, libelle] of [['autresAllergies', 'Allergies'], ['anticoagulation', 'Anticoagulation']] as const) {
      if (a[cle] !== null) continue;
      if (d.antecedentsInconnus?.includes(cle)) ajouter('ANTECEDENT_SECURITE_INCONNU', 'attention', `${libelle} : réponse inconnue`, 'Réponse inconnue confirmée : tenir compte de cette incertitude.', `${libelle} : inconnu`, 'Spécification finale R13');
      else manquant('ANTECEDENT_SECURITE_INCONNU', `${libelle} non renseignée`, 'Renseigner ou confirmer « Inconnu ».', `${libelle} : non renseigné`, 'Spécification finale R13');
    }
  }

  // ---------- Fonction rénale (§8.1, §9.4, §10.3) ----------
  const seuilVeineux = config.renal.seuilVeineuxOuSecondPassage.valeur!;
  const seuilRisque = d.voie === 'arterielle_premier_passage' ? config.renal.seuilArterielPremierPassage.valeur! : seuilVeineux;
  const inclus = config.renal.seuilInclus.valeur!;
  const sous = inclus ? '≤' : '<';
  const audessus = inclus ? '>' : '≥';
  const decimales = config.egfr.decimalesAffichage.valeur!;

  // Une créatinine jugée invraisemblable et non confirmée ne sert à aucune décision (Q19).
  const nonConfirmee = dfg.calcule && dfg.vraisemblance === 'invraisemblable' && !d.creatinine.confirmeeMalgreInvraisemblance;
  const dfgFiable = dfg.calcule && !nonConfirmee;
  const dfgAffiche = dfg.calcule && dfgFiable ? dfg.valeurAffichee : null;
  const dialyse = a.dialyse === true;
  const clairanceSaisie = d.creatinine.clairanceCockcroft;
  const clairanceConnue = clairanceSaisie != null && estPositif(clairanceSaisie) ? clairanceSaisie : null;
  const clairanceBasse = !dialyse && clairanceConnue !== null && clairanceConnue < casProfesseur.seuilClairanceMlMin;
  // Hémodialyse : pas de contre-indication ni d'hydratation systématique (cas 5).
  const patientARisqueRenal = !dialyse && dfgAffiche !== null && sousLeSeuil(dfgAffiche, seuilRisque, config);
  const dfgTresBas = !dialyse && dfgAffiche !== null && sousLeSeuil(dfgAffiche, config.renal.seuilAdapterHydratation.valeur!, config);
  const facteursRenaux = [
    a.pathologieRenaleHtaDiabete === true && 'pathologie rénale, HTA ou diabète',
    a.insuffisanceRenaleAigue === true && 'insuffisance rénale aiguë',
    a.dialyse === true && 'dialyse',
  ].filter(Boolean) as string[];
  const facteursInconnus = [a.pathologieRenaleHtaDiabete, a.insuffisanceRenaleAigue, a.dialyse].some((x) => x === null);
  let hydra: Hydratation | null = null;

  if (dialyse) {
    ajouter('DIALYSE_PAS_DE_CONTRE_INDICATION', 'info', 'Hémodialyse : pas de contre-indication',
      'Pas de séance supplémentaire à prévoir. Ne pas hyperhydrater.', 'Patient dialysé', 'Cas de test 5 (CONTRAST QUEST)');
  }
  if (clairanceBasse && !patientARisqueRenal) {
    avisRequis('CLAIRANCE_BASSE', 'Clairance basse — injection avec précaution',
      "Protocole d'hydratation IV (7 à 15 mL/kg au total, NaCl 0,9 % ou bicarbonate 1,4 %), à adapter en cas d'insuffisance cardiaque.",
      `Clairance ${fr(clairanceConnue!, 1)} mL/min < ${casProfesseur.seuilClairanceMlMin}`, 'Cas de test 2, 4 et 6 (CONTRAST QUEST)');
  }

  if (dfg.calcule) {
    if (dfg.horsAgeDeValidation) {
      ajouter('SCHWARTZ_HORS_VALIDATION', 'info', 'Formule hors de son âge de validation',
        "Schwartz révisée est utilisée en dehors de l'âge de sa population de validation : interpréter avec prudence.",
        `Âge ${fr(p.ageAns!, D.ageAns)} ans`, 'Schwartz 2009, Q20, Q21');
    }
    if (nonConfirmee) {
      ajouter('CREATININE_INVRAISEMBLABLE', 'attention', 'Créatinine inhabituelle',
        "Valeur hors de la plage attendue : vérifier l'unité (erreur d'unité ?) puis confirmer. Elle n'est pas utilisée tant qu'elle n'est pas confirmée.",
        `${fr(dfg.creatinineMgDl, D.creatinineMgDl)} mg/dL hors plage`, 'Q19');
    } else if (dfg.vraisemblance === 'invraisemblable') {
      ajouter('CREATININE_CONFIRMEE', 'info', 'Créatinine inhabituelle confirmée', 'Valeur confirmée par le manipulateur (tracé).',
        `${fr(dfg.creatinineMgDl, D.creatinineMgDl)} mg/dL hors plage`, 'Q19');
    } else if (dfg.vraisemblance === 'plage_non_configuree') {
      ajouter('VRAISEMBLANCE_NON_CONFIGUREE', 'info', 'Contrôle de vraisemblance non configuré',
        "Aucune plage de créatinine configurée : vérifier l'unité de la valeur saisie.", 'creatinine.plageVraisemblableMgDl vide', 'Q19, à valider');
    }
    if (patientARisqueRenal) {
      const hydratationAAdapter = dfgTresBas || a.insuffisanceCardiaque === true;
      hydra = hydratationAAdapter ? null : hydratation(p.poidsKg ?? Number.NaN, dfgAffiche, config);
      const reduction = config.dose.reductionRisqueRenalPct.valeur;
      const hydraTexte = hydra
        ? `hydratation IV d'environ ${fr(hydra.minMl, 0)} à ${fr(hydra.maxMl, 0)} mL (NaCl 0,9 % ou bicarbonate 1,4 %) avant, pendant et après`
        : hydratationAAdapter
          ? 'hydratation à adapter avec le médecin : risque de surcharge ; ne pas appliquer la plage standard sans avis'
          : 'hydratation IV (poids requis pour la quantifier)';
      const doseTexte = reduction === null ? 'envisager la dose minimale diagnostique' : `dose minimale : réduction proposée de ${reduction} %`;
      avisRequis('RISQUE_RENAL', 'Patient à risque rénal',
        `Validation de l'indication après avoir envisagé des alternatives ; ${hydraTexte} ; produit de basse osmolalité ou iso-osmolaire ; ${doseTexte}. ` +
          `Autres médicaments : AINS à discuter, pas d'arrêt systématique des IEC/ARA2, diurétiques au cas par cas.` +
          (urgence ? " En urgence, l'hydratation peut être faite après l'examen." : ''),
        `eDFG ${dfg.texte} ${sous} ${seuilRisque} — ${VOIES[d.voie]}, ${dfg.formule}`, '§8.1, §10.3');
    }
    // Validité du dosage (§8.1, §10.3), en jours calendaires ; le dernier jour compte encore.
    // AVC aigu en urgence et insuffisance rénale aiguë = « pathologie aiguë » : validité courte.
    const aigu = d.creatinine.patientAigu || urgence || a.insuffisanceRenaleAigue === true;
    const date = lireDate(d.creatinine.dateDosage);
    const graviteDate: Gravite = urgence ? 'info' : 'attention';
    if (d.creatinine.dateDosage === null) {
      ajouter('DATE_DOSAGE_ABSENTE', graviteDate, 'Date du dosage inconnue',
        'Renseigner la date du dosage de créatinine pour vérifier sa validité.', 'Date absente', '§8.1, §10.1');
    } else if (date === null) {
      ajouter('DATE_DOSAGE_INVALIDE', 'attention', 'Date du dosage illisible', 'Vérifier la date du dosage.', `« ${d.creatinine.dateDosage} »`, '§10.1');
    } else if (jourLocal(date) > jourLocal(maintenant)) {
      ajouter('DATE_DOSAGE_FUTURE', 'attention', 'Date du dosage dans le futur', 'Vérifier la date du dosage.', 'Date > aujourd’hui', '§10.1');
    } else {
      const limite = aigu
        ? ajouterJours(jourLocal(date), config.creatinine.validitePatientAiguJours.valeur!)
        : ajouterMois(jourLocal(date), config.creatinine.validitePatientStableMois.valeur!);
      if (jourLocal(maintenant) > limite) {
        const pourquoi = d.creatinine.patientAigu ? 'patient aigu ou hospitalisé' : urgence ? 'AVC aigu' : 'insuffisance rénale aiguë';
        ajouter('CREATININE_PERIMEE', graviteDate, 'Dosage de créatinine trop ancien',
          urgence ? 'Dosage à renouveler, sans retarder l’examen.' : 'Dosage à renouveler.',
          aigu
            ? `Plus de ${config.creatinine.validitePatientAiguJours.valeur} jours (${pourquoi})`
            : `Plus de ${config.creatinine.validitePatientStableMois.valeur} mois (patient stable)`,
          aigu && !d.creatinine.patientAigu ? `§8.1, §10.3 (AVC ou IRA = pathologie aiguë : ${DEDUCTION})` : '§8.1, §10.3');
      }
    }
  }

  if (dfgTresBas || a.insuffisanceCardiaque === true) {
    const motifs = [dfgTresBas && dfg.calcule && `eDFG ${dfg.texte} ${sous} ${config.renal.seuilAdapterHydratation.valeur}`, a.insuffisanceCardiaque === true && 'insuffisance cardiaque'].filter(Boolean);
    ajouter('HYDRATATION_A_ADAPTER', 'attention', 'Hydratation à adapter',
      "Hydratation à adapter avec le médecin : risque de surcharge. Ne pas appliquer la plage standard sans avis.", motifs.join(' ; '), '§8.1, §10.3');
  }

  if (!dfgFiable && !dialyse) {
    // eDFG non calculable ou non utilisable : on ne devine rien.
    const raison = dfg.calcule ? 'creatinine_non_confirmee' : dfg.raison;
    if (raison === 'sexe_absent' && !urgence) {
      manquant('SEXE_MANQUANT', 'Sexe manquant', 'Le sexe est nécessaire à la formule CKD-EPI.', 'CKD-EPI', `Formule CKD-EPI (${DEDUCTION})`);
    } else if (raison === 'creatinine_invalide' && !urgence) {
      manquant('CREATININE_INVALIDE', 'Créatinine invalide', "La valeur de créatinine saisie n'est pas valide.", 'Valeur invalide', '§10.1');
    }
    if (raison === 'creatinine_absente' && d.parcoursActualise) {
      if (facteursRenaux.length > 0) ajouter('DOSAGE_A_PROPOSER', 'info', 'Proposer le dosage de créatinine', 'Antécédent rénal : proposer un dosage.', `Facteur(s) : ${facteursRenaux.join(', ')}`, 'Spécification finale R04');
      if (urgence) avisRequis('FONCTION_RENALE_NON_EVALUEE', 'Fonction rénale non évaluée', 'Créatinine non disponible : décision médicale à tracer sans retarder l’urgence.', 'Créatinine non disponible', 'Réponses de l’équipe §6');
      else manquant('FONCTION_RENALE_NON_EVALUEE', 'Créatinine non disponible', 'Un dosage valide est requis en mode programmé.', 'Créatinine non disponible', 'Réponses de l’équipe §6');
    } else if (raison === 'creatinine_absente' && !urgence) {
      if (facteursRenaux.length === 0 && !facteursInconnus) {
        ajouter('DOSAGE_NON_REQUIS', 'info', 'Dosage de créatinine non requis',
          'Ni pathologie rénale, ni HTA, ni diabète, ni IRA, ni dialyse : le dosage n’est pas indispensable.', 'Aucun facteur de risque rénal', '§8.1');
      } else {
        ajouter('DOSAGE_A_PROPOSER', 'attention', 'Proposer le dosage de créatinine', 'Doser la créatinine avant l’examen.',
          facteursRenaux.length > 0 ? `Facteur(s) : ${facteursRenaux.join(', ')}` : 'Facteurs de risque rénaux non renseignés', '§8.1, §10.3');
      }
    } else if (raison !== 'creatinine_non_confirmee' || urgence) {
      const pourquoi: Record<string, string> = {
        creatinine_non_confirmee: 'Créatinine inhabituelle non confirmée : eDFG non utilisé',
        creatinine_absente: 'Créatinine non disponible',
        taille_absente: 'Taille manquante : eDFG non calculable',
        taille_invalide: 'Taille invalide : eDFG non calculable',
        creatinine_invalide: 'Créatinine invalide',
        sexe_absent: 'Sexe manquant (nécessaire à CKD-EPI)',
        age_absent: 'Âge manquant : formule indéterminée',
        age_invalide: 'Âge invalide : formule indéterminée',
      };
      if (urgence) {
        avisRequis('FONCTION_RENALE_NON_EVALUEE', 'Fonction rénale non évaluée',
          `${pourquoi[raison]}. Si l'état clinique le permet, attendre le résultat de la créatinine ; sinon injecter : décision médicale tracée, hydratation après l'examen en cas d'insuffisance rénale avancée.`,
          pourquoi[raison], '§8.1, §9.4');
      } else if (raison !== 'sexe_absent' && raison !== 'creatinine_invalide') {
        ajouter('FONCTION_RENALE_NON_EVALUEE', 'attention', 'Fonction rénale non évaluée', `${pourquoi[raison]}.`, pourquoi[raison], '§8.1, Q21');
      }
    }
  }

  // ---------- Metformine (§8.2) ----------
  if (a.metformine === true && !dialyse) {
    const duree = config.metformine.dureeArretHeures.valeur!;
    const clairance = d.creatinine.clairanceCockcroft;
    if (clairance != null && estPositif(clairance) && clairance < casProfesseur.seuilClairanceMlMin) {
      avisApresCoup('CLAIRANCE_METFORMINE_PRECAUTION', 'Clairance basse et metformine — précaution',
        `Selon le cas pédagogique : arrêt de la metformine à partir du jour de l'examen pendant ${duree} h et hydratation à discuter avec le médecin. Vérifier la méthode de clairance et la fonction rénale ; décision médicale.`,
        `Clairance saisie ${fr(clairance, 1)} mL/min < ${casProfesseur.seuilClairanceMlMin} ; metformine déclarée. La clairance ne remplace pas le DFGe.`,
        casProfesseur.source);
    }
    const motif =
      d.voie === 'arterielle_premier_passage'
        ? 'voie artérielle de premier passage'
        : a.insuffisanceRenaleAigue === true
          ? 'insuffisance rénale aiguë'
          : dfgAffiche !== null && sousLeSeuil(dfgAffiche, seuilVeineux, config)
            ? `eDFG ${frFixe(dfgAffiche, decimales)} ${sous} ${seuilVeineux}`
            : null;
    if (motif) {
      ajouter('METFORMINE_ARRET', 'attention', `Metformine : arrêt ${duree} h recommandé`,
        `Arrêt de la metformine le jour de l'examen pendant ${duree} h (§8.2) ; décision médicale.`, motif, '§8.2, §10.3');
    } else if (dfgAffiche !== null && !clairanceBasse) {
      ajouter('METFORMINE_POURSUIVRE', 'info', 'Metformine : ne pas arrêter',
        "Pas d'arrêt avant le scanner injecté.", `eDFG ${frFixe(dfgAffiche, decimales)} ${audessus} ${seuilVeineux}`, '§8.2, §10.3');
    } else if (clairanceConnue === null) {
      ajouter('METFORMINE_DFG_INCONNU', 'attention', 'Metformine : eDFG inconnu',
        "La règle d'arrêt dépend de l'eDFG : décision médicale après le résultat de la créatinine.",
        'eDFG non disponible', `§8.2 (${DEDUCTION})`);
    }
  }

  // ---------- Délai depuis la dernière injection (§8.1, §10.3 : seuil de 30 ou dialyse) ----------
  if (d.parcoursActualise && (d.contrasteRecent == null || (d.contrasteRecent && !d.dernierContraste))) {
    manquant('CONTRASTE_NON_RENSEIGNE', 'Dernier contraste non renseigné', 'Préciser si un contraste iodé récent a été administré et, si oui, sa date et son heure.', 'Historique du contraste incomplet', 'Spécification finale R07');
  }
  if (d.dernierContraste !== null) {
    const dernier = lireDate(d.dernierContraste);
    if (dernier === null) {
      ajouter('DATE_INJECTION_INVALIDE', 'attention', 'Date de la dernière injection illisible', 'Vérifier la date.', `« ${d.dernierContraste} »`, '§10.1');
    } else if (jourLocal(dernier) > jourLocal(maintenant) || (!estDateSeule(d.dernierContraste) && dernier > maintenant)) {
      ajouter('DATE_INJECTION_FUTURE', 'attention', 'Dernière injection dans le futur', 'Vérifier la date de la dernière injection.', 'Date > maintenant', '§10.1');
    } else {
      // Heure inconnue : on prend le pire cas (injection à la fin de ce jour-là).
      const sansHeure = estDateSeule(d.dernierContraste);
      const heures = Math.max(0, heuresEntre(sansHeure ? finDuJour(dernier) : dernier, maintenant));
      const normal = config.delaiEntreInjections.normalHeures.valeur!;
      const risque = config.delaiEntreInjections.risqueRenalHeures.valeur!;
      const dfgSousSeuil = dfgAffiche !== null && sousLeSeuil(dfgAffiche, seuilVeineux, config);
      const delaiRisque = a.dialyse === true || dfgSousSeuil || clairanceBasse;
      const texte = sansHeure
        ? `heure non saisie : au moins ${fr(heures, D.dureeS)} h (pire cas)`
        : `${fr(heures, D.dureeS)} h depuis la dernière injection`;
      if (heures < normal || (delaiRisque && heures < risque)) {
        ajouter('DELAI_INSUFFISANT', 'attention', 'Délai insuffisant depuis la dernière injection',
          delaiRisque ? `Délai requis : ${risque} h (eDFG sous ${seuilVeineux} ou dialyse).` : `Délai requis : ${normal} h.`,
          `${texte} < ${delaiRisque ? risque : normal} h`, '§8.1, §10.3');
      } else if (heures < risque && dfgAffiche === null && clairanceConnue === null && a.dialyse !== false) {
        ajouter('DELAI_A_VERIFIER', 'attention', 'Délai à vérifier',
          `Suffisant seulement si l'eDFG est au-dessus de ${seuilVeineux} et sans dialyse : ${risque} h sinon.`, texte, `§8.1, §10.3 (${DEDUCTION})`);
      } else if (heures < risque && dfgAffiche === null && clairanceConnue === null) {
        ajouter('DELAI_A_VERIFIER', 'attention', 'Délai à vérifier',
          `Suffisant seulement si l'eDFG est au-dessus de ${seuilVeineux} : ${risque} h sinon (eDFG inconnu).`, texte, `§8.1, §10.3 (${DEDUCTION})`);
      }
    }
  }

  // ---------- Débit, cathéter, veines (§7.3 étape 5, §8, §10.3) ----------
  if (d.parcoursActualise && d.sitePonction === null) {
    manquant('SITE_NON_RENSEIGNE', 'Site de ponction non renseigné', 'Renseigner le site de ponction.', 'Site de ponction manquant', 'Spécification finale R12');
  }
  if (d.parcoursActualise && !injection) {
    const table = config.catheter.debitMaxMlSParCalibre.valeur!;
    if (!d.calibre || !Object.hasOwn(table, d.calibre) || table[d.calibre] === null) {
      ajouter('CAPACITE_CATHETER_INCONNUE', 'attention', 'Capacité du cathéter non renseignée', 'Vérifier le débit maximal dans la notice avant l’injection.', d.calibre ? `Débit maximal du ${d.calibre} non configuré` : 'Calibre non renseigné', 'Spécification finale R11');
    }
    if (d.veinesFragiles) ajouter('VEINES_FRAGILES', 'attention', 'Veines fragiles', 'Réduire le débit, réaliser le test de reflux au sérum et surveiller l’extravasation ; valeur à fixer par le radiologue.', 'Veines fragiles', 'Spécification finale R12');
    if (p.ageAns !== null && p.ageAns < config.patient.ageAdulteAns.valeur!) ajouter('PROTOCOLE_PEDIATRIQUE', 'attention', 'Protocole pédiatrique à valider', 'Débit à définir avec le radiologue, test de reflux et surveillance de l’extravasation.', 'Patient pédiatrique', 'Spécification finale R12');
  }
  if (injection) {
    if (injection.capaciteCatheterInconnue) {
      ajouter('CAPACITE_CATHETER_INCONNUE', 'attention', 'Capacité du cathéter non renseignée',
        'Vérifier sur la notice que le cathéter supporte le débit prévu.',
        d.calibre ? `Débit maximal du ${d.calibre} non configuré` : 'Calibre non renseigné', '§10.3, Q15');
    }
    if (d.veinesFragiles) {
      ajouter('VEINES_FRAGILES', 'attention', 'Veines fragiles',
        injection.debitReduitNonConfigure
          ? "Envisager un débit réduit ; test de reflux au sérum ; surveiller l'extravasation."
          : `Débit réduit proposé : ${fr(injection.debitMlS, D.debitMlS)} mL/s ; test de reflux au sérum ; surveiller l'extravasation.`,
        'Veines fragiles', '§8, §10.3');
    }
  }
  if (d.sitePonction === 'main_poignet') {
    ajouter('PONCTION_MAIN_POIGNET', 'attention', 'Ponction à la main ou au poignet',
      "Risque d'extravasation : préférer une voie de bon calibre au pli du coude ; test de reflux ; surveillance.", 'Site : main ou poignet', '§8');
  }
  if (d.choix && (volumeChoisi === null || debitChoisi === null)) {
    manquant('CHOIX_INVALIDE', 'Volume ou débit choisi invalide', 'Vérifier le volume et le débit saisis.',
      volumeChoisi === null ? 'Volume invalide' : 'Débit invalide', '§10.1');
  }
  if (d.injecte && volumeInjecte === null) {
    ajouter('VOLUME_INJECTE_INVALIDE', 'attention', 'Volume injecté invalide', 'Vérifier le volume réellement injecté (traçabilité).',
      'Valeur invalide', '§10.4');
  }
  if (d.choix && debitChoisi !== null) {
    const table = config.catheter.debitMaxMlSParCalibre.valeur!;
    const max = d.calibre !== null && Object.hasOwn(table, d.calibre) ? table[d.calibre] : null;
    if (max !== null && comparer(debitChoisi, max) > 0) {
      ajouter('DEBIT_SUPERIEUR_CATHETER', 'attention', 'Débit supérieur à la capacité du cathéter', 'Vérification : réduire le débit ou changer de voie.',
        `${fr(debitChoisi, D.debitMlS)} mL/s > ${max} mL/s (${d.calibre})`, '§10.3');
    }
    const maxFragiles = config.catheter.debitMaxVeinesFragilesMlS.valeur;
    if (d.veinesFragiles && maxFragiles !== null && comparer(debitChoisi, maxFragiles) > 0) {
      ajouter('DEBIT_SUPERIEUR_VEINES_FRAGILES', 'attention', 'Débit élevé sur veines fragiles', 'Débit supérieur au débit réduit configuré.',
        `${fr(debitChoisi, D.debitMlS)} mL/s > ${maxFragiles} mL/s`, '§10.3, Q26');
    }
    const f = d.protocole ? d.protocole.debitMlS : config.protocoleAvc.debitMlS.valeur!;
    if (f && position(debitChoisi, f) !== 'dans') {
      ajouter('DEBIT_HORS_FOURCHETTE', 'info', 'Débit hors de la fourchette du protocole', 'Débit choisi hors de la fourchette courante.',
        `${fr(debitChoisi, D.debitMlS)} mL/s hors de ${f.min} – ${f.max} mL/s`, `§7.2 (${DEDUCTION})`);
    }
  }

  // ---------- Écarts (Q22) : en iode, avant puis après l'injection ----------
  if (dose.calculee) {
    const conc = dose.produit.concentrationMgIParMl;
    const signe = (x: number) => `${x > 0 ? '+' : ''}${fr(x, 1)} %`;
    const fourchette = d.protocole?.volumeMl;
    const ecartHorsProtocole = fourchette && fourchette.min !== fourchette.max
      ? position(volumeChoisi ?? dose.volumeMl, fourchette) !== 'dans'
      : volumeChoisi !== null && depasseTolerance(dose.doseProposeeGI, doseGI(volumeChoisi, conc), config);
    if (volumeChoisi !== null && ecartHorsProtocole) {
      avisRequis('ECART_CHOIX', 'Écart avec la dose proposée',
        'La dose choisie diffère de la proposition : validation par le radiologue.',
        `${fr(volumeChoisi, D.volumeMl)} mL au lieu de ${fr(dose.volumeMl, D.volumeMl)} mL (${signe(ecartPct(dose.doseProposeeGI, doseGI(volumeChoisi, conc)))}, tolérance ${config.dose.toleranceEcartPct.valeur} %)`,
        '§10.4, Q22');
    }
    const reference = volumeChoisi !== null ? doseGI(volumeChoisi, conc) : dose.doseProposeeGI;
    if (volumeInjecte !== null && depasseTolerance(reference, doseGI(volumeInjecte, conc), config)) {
      avisApresCoup('ECART_INJECTION', 'Écart entre la dose prévue et la dose injectée',
        'Le volume réellement injecté diffère du volume prévu : validation par le radiologue après coup.',
        `${fr(volumeInjecte, D.volumeMl)} mL injectés (${signe(ecartPct(reference, doseGI(volumeInjecte, conc)))})`, '§10.4, Q22');
    }
  } else {
    // Aucune dose proposée : toute dose fixée à la main passe par le radiologue (§10.4) — avant
    // l'injection pour le choix (programmé), après coup pour le volume injecté.
    const message = "Aucune dose n'a pu être proposée : validation par le radiologue.";
    if (volumeChoisi !== null) {
      avisRequis('ECART_SANS_PROPOSITION', 'Dose fixée sans proposition', message, `${fr(volumeChoisi, D.volumeMl)} mL choisis`, '§10.4');
    }
    if (volumeInjecte !== null) {
      avisApresCoup('ECART_SANS_PROPOSITION', 'Dose injectée sans proposition', message, `${fr(volumeInjecte, D.volumeMl)} mL injectés`, '§10.4');
    }
  }

  // Alertes non affichées :
  // - capacité du cathéter non renseignée ;
  // - créatinine non disponible, quand elle est estimée à partir de la clairance saisie.
  const creatinineDeduite = d.creatinine.valeur === null && creatinineEstimee !== null;
  const masquees = alertes.filter((x) => x.code === 'CAPACITE_CATHETER_INCONNUE' || (creatinineDeduite && x.code === 'FONCTION_RENALE_NON_EVALUEE'));
  for (const x of masquees) alertes.splice(alertes.indexOf(x), 1);

  alertes.sort((x, y) => ORDRE.indexOf(x.gravite) - ORDRE.indexOf(y.gravite));
  // Avec une clairance saisie, l'absence de dosage de créatinine ne change pas à elle seule le résultat.
  const verdict: Verdict = alertes.some((x) => x.code === 'CONTRE_INDICATION_PRODUIT')
    ? 'contre_indiquee'
    : alertes.some((x) => CODES_PRECAUTION.includes(x.code) && !(x.code === 'FONCTION_RENALE_NON_EVALUEE' && clairanceConnue !== null))
      ? 'precaution'
      : 'possible';

  return {
    verdict,
    dfg,
    dfgIndirect,
    dfgFiable,
    dose,
    injection,
    hydratation: hydra,
    patientARisqueRenal,
    patientARisqueProvisoire: alertes.some((x) => ['REACTION_ANTERIEURE', 'RISQUE_RENAL', 'METFORMINE_ARRET', 'GROSSESSE_POSSIBLE', 'THYROIDE', 'HYDRATATION_A_ADAPTER', 'BETABLOQUANT', 'CLAIRANCE_BASSE', 'CONTRE_INDICATION_PRODUIT'].includes(x.code)),
    alertes,
    exigences: {
      validationManipulateurBloquee: alertes.some((x) => x.gravite === 'bloquant'),
      radiologueAvantInjection: alertes.some((x) => x.radiologue === 'avant_injection'),
      radiologueApresCoup: alertes.some((x) => x.radiologue === 'apres_coup'),
      clotureBloquee: alertes.some((x) => x.clotureSansAvisInterdite),
    },
  };
}
