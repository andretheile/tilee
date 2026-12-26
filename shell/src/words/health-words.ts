// Words that are about somebody's health, in the languages of the page. They decide only what the tile
// Memory leaves out at rest (notes/at-rest.ts), where a visitor may read it: a word too many costs a line
// there, one too few tells the visitor. So whoever is in doubt about one adds it. Harmless words that
// look like one of these stand in the test (shell/test/memory-map.test.ts), as do those that must be known.

const list = (text: string): string[] => text.trim().split(/\s+/);

/** Beginnings of words: "allerg" is for "allergy", "allergic" and "Allergie". */
const BEGINNINGS = new Set([
  // i18n-ignore: being ill, and who and what helps
  ...list(`aching addict ailment ambulance anaesth anesth clinic convalesc diagnos disab disease doctor fever handicap headache health hospital hurt illness impair injur medic operat
    painful painkill paramed patient pharmac prescri recovering sick suffer surgeon surgery surgical symptom syndrom therap treatment unwell wound`),
  ...list(`apothek arznei attest befund behinder beschwerde bettläg chirurg doktor erkrank genesen genesung gesund heilprakt klinik krank leidet medizin notaufnahme pflege praxis reha rettungsd
    rettungsw rezeptpflicht unheilbar untersuchung vorsorge`),
  // i18n-ignore: medicines, and what is done
  ...list(`antibio antidepress antihist aspirin biops catheter chemo cortiso dialys dosage epipen ibuprofen infusion inhala inhale inhali inject insulin laxativ melatonin morphin ointment opioid
    paracetamol penicillin radiation radiother ritalin sedat statins steroid supplements syringe tablet transfusion transplant ultraso vaccin xray`),
  ...list(`antidepr augentropf beatmung bestrahl betäub dosier endosk impf injektion katheter kortison cortison medikament narkose nasenspr nasentropf operier salbe schlafmittel schlaftabl
    schrittmacher sonogra spritze ultrasch`),
  // i18n-ignore: infections
  ...list(`bacteri chickenpox chlamyd coronav covid gonorr hepat herpes infect influenza lyme malaria measles meningit mumps norovir parasit pneumon quarant rubella salmonel scabies sepsis shingles
    syphil tetanus tonsil tubercul virus`),
  ...list(`bakteri borrel coronaimpf coronatest entzünd erkält fußpilz gelbsucht grippe gürtelrose infekt kopfläus läuse masern nagelpilz ringelröt röteln scharlach tuberk windpocken zeckenb zeckenst`),
  // i18n-ignore: colds, stomach, allergies
  ...list(`allerg anaphyl appendic asthma bronchi celiac coeliac colitis constipat copd cough crohn diarrh gastri gastro gluten hayfever intoleran jaundice lactose nausea reflux sinusit sneez stomach
    ulcer vomit`),
  ...list(`bauchkr bauchsp brechd darment darmfl darmkr darmsp durchfall erbrech erbroch fieber gallenbl gallenst heiser husten laktose magenb magend magenge magenk magens nebenhöhl schnupf schüttelfr
    sodbrenn übel unverträg verdauungsb verdauungss verstopfung zöliak`),
  // i18n-ignore: heart, blood, inner organs
  ...list(`anaemi anemi aneurysm angina arrhythm arterio bladder blood cardiac cardiol cardiov cholester diabet embol hypertens hypotens kidney leukaemi leukemi lymph pacemaker prostat thrombo thyroid
    urolog varicose`),
  ...list(`anämi blut harnw herzfehl herzflim herzinf herzins herzkath herzklapp herzop herzprobl herzrhythm herzschritt herzschw herzstill hypertonie infarkt kardiol leberent leberwert leberz leukäm
    niere schilddr schlaganf stoffwechsel zucker`),
  // i18n-ignore: cancer
  ...list(`cancer carcino malignan mammogra melanom metasta oncolog palliat polyp hospice tumour`),
  ...list(`bösartig gutartig hospiz karzin onkolog zyste`),
  // i18n-ignore: nerves, senses, skin
  ...list(`alzheim amput aphasi apnea apnoe blindness cataract concuss deafness dementia dermat dizz dyscalcul dyslex eczema epilep faint glaucom hearing incontinen itching itchy migraine narcolep
    neurolog neuropath ophthal optician paraly parkinson psoria sclerosis seizure stutter tinnitus tourette vertigo`),
  ...list(`akne bewusstlos demenz dyskalk ekzem erblind gehirnersch gehörlos glaukom hirnhaut hirnschl hörgerät hörsturz hörtest hörverl juckreiz legasthen logopä lähmung migräne neuroderm ohnmacht
    ohnmächt schnarch schuppenfl schwerhör schwindel sehschw sehstör sehtest sprachstör stotter`),
  // i18n-ignore: bones, muscles, teeth
  ...list(`arthr backache chiropract cramp crutch dental dentist fibromyal fractur knee orthodon orthop osteo physio prosthe rheum sciatic scolio splint sprain swollen teeth tendin tendon tooth
    wheelchair`),
  ...list(`armbruch bandscheib beinbruch bänderr eingegips gebroch gehhilfe gehstock geprellt geschwollen gipsarm gipsbein gipsverb hexensch hüftbruch hüftgel hüftop hüftprob hüftprot ischias karies
    kieferorth knie knochenbr kreuzband krück meniskus muskelfas paradont parodont prothes rippenbr rollator rollstuhl schleudertr skolio verrenk verstauch wirbelbr wirbels wurzelbeh`),
  // i18n-ignore: what goes on in somebody, and what somebody cannot leave off
  ...list(`abuse abusi adhd alcohol anorex anxi asperger autis bipolar borderline bulimi burnout counsel depress detox drunk insomni mental overdos panic psych relapse rehab schizo smoker smoking sober
    sobriety suicid trauma`),
  ...list(`adhs alkohol angstst angstzust depri drogen entgift entzug erschöpf essstör esssucht magersucht missbrauch nervenzus nikotin panik persönlichkeitsst raucher rauchstop rückfall rückfäll
    schlaflos schlafstör selbsthilfe selbstmord selbstverl spielsucht suchtb suchtg suchth suchtk suchtm suchtp suchtt suizid süchtig trinker trunksu überdos zwangsged zwangsst`),
  // i18n-ignore: bodies, children to come, and none
  ...list(`abortion antenatal breastfe caesarean cesarean contracep endometri erectil fertility gynaec gynec hormon hysterect immun impoten infertil menopaus menstr midwi miscarr obes obstet ovari ovary
    overweight ovulat postnatal postpartum pregnan prenatal pubert stillbirth stillborn testosteron underweight uterus vasectom`),
  ...list(`abtreib adipos befrucht eierst eisprung entbind erektion fehlgeburt frühgeburt gebärmutter geburtsvorb gynäk hebamme inkontinen kaiserschn kinderwunsch samensp schwanger totgeburt trisomi
    unfruchtb untergewicht vasekt verhütung wechseljahr wochenbett zyklus übergewicht`),
  // i18n-ignore: the rest
  ...list(`chronisch diät genetic insektenst lebensgef poison sonnenbrand sonnenst sunburn sunstroke vergift`),
]);

/** Whole words, which harmless ones begin with: "ill" and "illustration", "Kur" and "Kurs", "Darm" and "Darmstadt". */
const WHOLE = new Set([
  // i18n-ignore: words to look for
  ...list(`ache aches acne aids bandage bandages blind brain bypass carer carers chronic coma corona cyst cysts deaf diet diets disorder disorders dose doses drug drugs dying flu gout gp hernia hiv icu ill itch
    itches ivf jab jabs lice liver lump lumps mri nits numb nurse nurses nursing ocd pain pains period periods pill pills pms poorly ptsd rash rashes sore stent stents stitches strep stroke strokes wart
    warts weighs`),
  ...list(`anfall anfälle anfällen ausgebrannt ausschlag ct darm dement demente dementen dementer dr ecg eeg ekg gebiss gicht gips herzanfall hüfte koma kur leber lunge lungen magen mrt narbe narben nüchtern
    op periode pille pillen ptbs spange stoma taub viren warze warzen wehen wiegt wunde wunden zerrung`),
]);

/** Parts of a word, wherever they stand in it, as German joins them: "Zahnschmerzen", "Kinderarzt" (but not "Schwarztee"). */
const PARTS = new RegExp(
  list(`allerg (?<!schw)[aä]rzt bauchweh behand behinder diagnos entzünd erkrank geimpf gelähm gluten halsweh hautausschl hormon husten hustet immunerkr impfung implant infekt inkontinen intoleran klinik
    kopfweh krampf krämpf krank krebs medikament narkose notoperation ohrenweh phobi platzwund prellung rückenweh röntg schmerz schnittwund schnupfen schürfwund schwanger sklerose spiegelung syndrom therap
    trauma tumor unverträg verletz virus zahn zähn`).join('|'),
  'u',
);

/** Several words, or one with a hyphen, as they stand one after the other; the last one may go on. */
const PHRASES = list(`aa_meeting bad_back birth_control burn_out burned_out burnt_out care_home check_up ct_scan drinking_problem eating_disorder expecting_a_baby eye_drops eye_test hay_fever head_lice
  heart_attack heart_condition heart_disease heart_failure heart_murmur heart_problem heart_rate heart_rhythm heart_trouble heart_valve hip_replacement in_a_cast in_plaster intensive_care lose_weight
  losing_weight lost_weight memory_loss morning_after_pill nervous_breakdown new_hip plaster_cast quit_smoking root_canal runny_nose self_harm sleep_apn slipped_disc special_needs std_test sti_test
  stopped_drinking test_results tick_bite walking_frame walking_stick weight_loss x_ray zimmer_frame
  auf_rezept künstliche_ernährung neue_hüfte rauchen_aufgeh trinkt_nicht_mehr tat_weh tun_weh tut_ihm_weh tut_ihr_weh tut_mir_weh tut_weh weh_getan weh_tun weh_tut`).map((phrase) => ` ${phrase.replaceAll('_', ' ')}`);
/** What is broken or sprained of somebody, with up to two words between. */
const BROKEN = / (?:broke|broken|dislocated|pulled|twisted)(?: \p{L}+){0,2} (?:ankle|arm|back|bone|collarbone|elbow|finger|foot|hand|hip|jaw|leg|muscle|neck|nose|rib|shoulder|toe|wrist)s? /u;

function known(word: string): boolean {
  if (WHOLE.has(word) || PARTS.test(word)) return true;
  for (let end = 3; end <= word.length; end++) if (BEGINNINGS.has(word.slice(0, end))) return true;
  return false;
}

export function aboutHealth(text: string): boolean {
  const words = text.normalize('NFC').toLowerCase().match(/\p{L}+/gu) ?? [];
  // "Aerztin" and "Roentgen" are written so where there is no umlaut to press.
  if (words.some((word) => known(word) || (/[aou]e/.test(word) && known(word.replace(/ae/g, 'ä').replace(/oe/g, 'ö').replace(/ue/g, 'ü'))))) return true;
  const line = ` ${words.join(' ')} `;
  return PHRASES.some((phrase) => line.includes(phrase)) || BROKEN.test(line);
}
