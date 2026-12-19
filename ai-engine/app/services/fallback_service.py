"""Controlled multilingual explanations preserve source values without model arithmetic."""

from app.core.bedrock_config import Language
from app.schemas.generative_ai import EvidenceFact, ExplanationPlan, PlannedAction
from app.services.context_builder import BuiltContext

LABELS: dict[str, tuple[str, str, str]] = {
    "initial_net_demand": ("initial net need", "प्रारंभिक शेष आवश्यकता", "shuruaati baaki zaroorat"),
    "remaining_net_demand": ("remaining net need", "शेष आवश्यकता", "baaki zaroorat"),
    "recommended_allocation": ("proposed allocation", "प्रस्तावित आवंटन", "proposed allocation"),
    "fairness_target": ("fair-share target", "न्यायसंगत हिस्से का लक्ष्य", "fair-share target"),
    "risk_score": ("risk score", "जोखिम स्कोर", "risk score"),
    "risk_classification": ("risk classification", "जोखिम वर्ग", "risk varg"),
    "current_required": ("current requirement", "वर्तमान आवश्यकता", "abhi ki zaroorat"),
    "current_net_demand": ("current net unmet need", "वर्तमान शेष आवश्यकता", "abhi ki baaki zaroorat"),
    "available_quantity": ("available at shelter", "शेल्टर में उपलब्ध", "shelter mein uplabdh"),
    "confirmed_incoming": ("committed incoming", "आने के लिए प्रतिबद्ध", "aane ke liye committed"),
    "physical_shortage": ("physical shortage", "भौतिक कमी", "stock ki kami"),
    "projected_required": ("projected requirement", "अनुमानित आवश्यकता", "anumaanit zaroorat"),
    "projected_net_demand": (
        "projected net need",
        "अनुमानित शेष आवश्यकता",
        "anumaanit baaki zaroorat",
    ),
    "additional_projected_demand": (
        "additional projected need",
        "अतिरिक्त अनुमानित आवश्यकता",
        "atirikt anumaanit zaroorat",
    ),
    "current_temperature": ("observed temperature", "दर्ज तापमान", "darj taapmaan"),
    "forecast_minimum_temperature": (
        "forecast minimum temperature",
        "अनुमानित न्यूनतम तापमान",
        "anumaanit nyoontam taapmaan",
    ),
    "whole_bundle_quantity": ("whole bundle quantity", "पूरे बंडल की मात्रा", "poore bundle ki maatra"),
    "reallocation_status": (
        "reallocation recommendation",
        "पुनः आवंटन सुझाव",
        "dobara allocation ka sujhaav",
    ),
    "current_destination": ("current destination", "वर्तमान गंतव्य", "abhi ka destination"),
    "recommended_destination": ("suggested destination", "सुझाया गंतव्य", "sujhaaya destination"),
    "alternative_priority": ("alternative priority", "विकल्प की प्राथमिकता", "vikalp ki priority"),
    "alternative_net_demand": (
        "alternative net need",
        "विकल्प की शेष आवश्यकता",
        "vikalp ki baaki zaroorat",
    ),
    "alternative_eligibility": (
        "alternative eligibility",
        "विकल्प की पात्रता",
        "vikalp ki eligibility",
    ),
    "original_net_need": (
        "original destination net need",
        "मूल गंतव्य की शेष आवश्यकता",
        "original destination ki baaki zaroorat",
    ),
    "allocation_quantity": ("recommended quantity", "सुझाई मात्रा", "sujhaayi maatra"),
    "allocation_priority_score": ("priority score", "प्राथमिकता स्कोर", "priority score"),
    "allocation_fair_share_contribution": (
        "fair-share quantity",
        "न्यायसंगत हिस्से की मात्रा",
        "fair-share ki maatra",
    ),
    "allocation_available_source_stock": (
        "source available stock",
        "स्रोत पर उपलब्ध स्टॉक",
        "source par uplabdh stock",
    ),
    "allocation_remaining_shelter_demand": (
        "remaining shelter need",
        "शेल्टर की शेष आवश्यकता",
        "shelter ki baaki zaroorat",
    ),
    "total_recommended_allocation": (
        "total recommended allocation",
        "कुल सुझाया आवंटन",
        "kul sujhaaya allocation",
    ),
    "remaining_unmet_demand": ("remaining unmet need", "शेष अपूर्ण आवश्यकता", "baaki adhoori zaroorat"),
    "eligible_supply": ("eligible supply", "पात्र आपूर्ति", "patra supply"),
    "fair_share_allocated": ("fair-share allocation", "न्यायसंगत आवंटन", "fair-share allocation"),
}
for component, translations in {
    "temperature": ("temperature contribution", "तापमान का योगदान", "taapmaan ka yogdaan"),
    "shortage": ("shortage contribution", "कमी का योगदान", "kami ka yogdaan"),
    "vulnerability": (
        "aggregate vulnerability contribution",
        "समूह की संवेदनशीलता का योगदान",
        "samooh ki vulnerability ka yogdaan",
    ),
    "occupancy": ("occupancy contribution", "अधिभोग का योगदान", "occupancy ka yogdaan"),
}.items():
    LABELS[component + "_contribution"] = translations

ACTION_TEXT = {
    "REVIEW_PRIORITY": (
        "Review this shelter's recorded risk with the NGO team.",
        "एनजीओ टीम के साथ इस शेल्टर के दर्ज जोखिम की समीक्षा करें।",
        "NGO team ke saath is shelter ka darj risk review karein.",
    ),
    "REVIEW_SHORTAGE": (
        "Review the unmet need before planning additional stock.",
        "अतिरिक्त स्टॉक की योजना से पहले शेष आवश्यकता की समीक्षा करें।",
        "Atirikt stock ki planning se pehle baaki zaroorat review karein.",
    ),
    "REVIEW_ALLOCATION": (
        "Review the proposed allocation and limited supply; obtain NGO approval.",
        "प्रस्तावित आवंटन और सीमित आपूर्ति की समीक्षा करें; एनजीओ की मंजूरी लें।",
        "Proposed allocation aur limited supply review karein; NGO ki manzoori lein.",
    ),
    "REVIEW_SCENARIO": (
        "Compare this hypothetical scenario and its trade-offs before deciding.",
        "निर्णय से पहले इस काल्पनिक परिदृश्य और उसके प्रभावों की तुलना करें।",
        "Faisle se pehle is hypothetical scenario aur trade-offs ki tulna karein.",
    ),
    "REVIEW_REASSIGNMENT": (
        "Review the whole bundle and original destination's need; NGO approval is required.",
        "पूरे बंडल और मूल गंतव्य की आवश्यकता की समीक्षा करें; एनजीओ की मंजूरी आवश्यक है।",
        "Poora bundle aur original destination ki zaroorat review karein; "
        "NGO ki manzoori zaroori hai.",
    ),
    "VERIFY_DATA": (
        "Verify the source snapshot and missing information with the NGO team.",
        "एनजीओ टीम के साथ स्रोत डेटा और अनुपलब्ध जानकारी की पुष्टि करें।",
        "NGO team ke saath source data aur missing jaankari verify karein.",
    ),
}
NOTICES = {
    "SOURCE_SNAPSHOT_ONLY": (
        "Based only on the supplied authorized snapshot; not a live database check.",
        "केवल दिए गए अधिकृत डेटा पर आधारित; लाइव डेटाबेस जाँच नहीं है।",
        "Sirf diye gaye authorized snapshot par aadharit; live database check nahi hai.",
    ),
    "NO_OPERATION_EXECUTED": (
        "Advisory only. Human approval is required; no operational action was executed.",
        "केवल सलाह है। मानवीय मंजूरी आवश्यक है; कोई संचालन कार्रवाई नहीं हुई है।",
        "Sirf salaah hai. Human approval zaroori hai; koi operational action nahi hua.",
    ),
    "INCOMPLETE": (
        "Some source data is incomplete or needs manual review; unknown values remain unknown.",
        "कुछ जानकारी अधूरी है या समीक्षा चाहिए; अज्ञात मान अज्ञात ही हैं।",
        "Kuch jaankari adhoori hai ya review chahiye; unknown values unknown hi hain.",
    ),
    "STALE_WEATHER": (
        "Weather is stale or expired; verify current conditions before acting.",
        "मौसम डेटा पुराना है; कार्रवाई से पहले वर्तमान स्थिति की पुष्टि करें।",
        "Weather data puraana hai; action se pehle current conditions verify karein.",
    ),
    "OLD_SOURCE": (
        "Source calculations are older than the freshness window; "
        "refresh before an operational decision.",
        "स्रोत गणनाएँ पुरानी हैं; संचालन निर्णय से पहले ताज़ा डेटा लें।",
        "Source calculations puraani hain; operational faisle se pehle taaza data lein.",
    ),
    "FUTURE_SOURCE": (
        "A source timestamp is in the future; verify the snapshot clock.",
        "स्रोत का समय भविष्य का है; डेटा के समय की पुष्टि करें।",
        "Source ka samay future ka hai; snapshot clock verify karein.",
    ),
    "SYNTHETIC": (
        "Synthetic demonstration data; not evidence of actual shelter conditions.",
        "काल्पनिक प्रदर्शन डेटा; वास्तविक शेल्टर स्थिति का प्रमाण नहीं है।",
        "Synthetic demo data hai; asli shelter conditions ka pramaan nahi hai.",
    ),
    "TRUNCATED": (
        "Context was reduced by removing whole evidence rows; the explanation is not exhaustive.",
        "सीमा के कारण कुछ साक्ष्य हटाए गए हैं; यह पूरा विवरण नहीं है।",
        "Limit ke kaaran kuch evidence hataaya gaya; yeh poora vivaran nahi hai.",
    ),
    "PROJECTED": (
        "Projected values are planning estimates, not current verified shortages.",
        "अनुमानित मान योजना के लिए हैं; वर्तमान सत्यापित कमी नहीं हैं।",
        "Projected values planning ke estimates hain; current verified shortage nahi hain.",
    ),
    "HYPOTHETICAL": (
        "Scenario changes are hypothetical and do not represent physical receipt or delivery.",
        "परिदृश्य के बदलाव काल्पनिक हैं; वास्तविक प्राप्ति या डिलीवरी नहीं हैं।",
        "Scenario changes hypothetical hain; physical receipt ya delivery nahi hain.",
    ),
    "RECOMMENDED": (
        "Recommended quantities are proposals, not approved or delivered resources.",
        "सुझाई मात्राएँ प्रस्ताव हैं; मंजूर या पहुँचाए संसाधन नहीं हैं।",
        "Sujhaayi quantities proposals hain; approved ya delivered resources nahi hain.",
    ),
    "WHOLE_BUNDLE_ONLY": (
        "Whole bundles only; original-destination trade-offs require NGO review.",
        "केवल पूरा बंडल; मूल गंतव्य पर प्रभाव की एनजीओ समीक्षा आवश्यक है।",
        "Sirf poora bundle; original destination ke trade-offs ka NGO review zaroori hai.",
    ),
    "MISSING_INPUTS": (
        "Supply the relevant structured engine inputs or calculation results.",
        "संबंधित संरचित इनपुट या गणना परिणाम दें।",
        "Sambandhit structured inputs ya calculation results dein.",
    ),
    "INACTIVE_OR_EMPTY": (
        "Inactive or empty shelters require eligibility review before prioritization.",
        "प्राथमिकता से पहले निष्क्रिय या खाली शेल्टर की पात्रता जाँचें।",
        "Priority se pehle inactive ya khaali shelter ki eligibility check karein.",
    ),
    "NEW_CALCULATION_REQUIRED": (
        "This question needs a deterministic calculation. "
        "Supply structured inputs to the suggested engine endpoint.",
        "इस प्रश्न के लिए गणना चाहिए। सुझाए इंजन एंडपॉइंट पर संरचित इनपुट दें।",
        "Is sawaal ke liye deterministic calculation chahiye. "
        "Suggested engine endpoint par structured inputs dein.",
    ),
    "QUESTION_UNSUPPORTED": (
        "The supplied context does not establish an answer to this question.",
        "दिए गए डेटा से इस प्रश्न का उत्तर स्थापित नहीं होता।",
        "Diye gaye context se is sawaal ka jawaab nahi milta.",
    ),
}


def local(values: tuple[str, str, str], language: Language) -> str:
    return values[("en", "hi", "hinglish").index(language)]


def notice_text(code: str, language: Language) -> str:
    return local(NOTICES[code], language)


def fact_text(fact: EvidenceFact, language: Language) -> str:
    label = local(
        LABELS.get(
            fact.metric,
            (
                fact.metric.replace("_", " "),
                "परिदृश्य मान " + fact.metric,
                "scenario value " + fact.metric,
            ),
        ),
        language,
    )
    value = (
        local(("unknown", "अज्ञात", "unknown"), language) if fact.value is None else str(fact.value)
    )
    resource = (
        f" {fact.resource_type.value}"
        if fact.resource_type and fact.resource_type.value != fact.unit
        else ""
    )
    if fact.metric.startswith("scenario_"):
        name, side = fact.metric.removeprefix("scenario_").rsplit("_", 1)
        labels = {
            "resource_coverage_percentage": (
                "resource coverage",
                "संसाधन कवरेज",
                "resource coverage",
            ),
            "net_unmet_demand": ("net unmet need", "शेष आवश्यकता", "baaki zaroorat"),
            "recommended_allocation": (
                "proposed allocation",
                "प्रस्तावित आवंटन",
                "proposed allocation",
            ),
            "remaining_unmet_demand": (
                "remaining unmet need",
                "शेष अपूर्ण आवश्यकता",
                "baaki adhoori zaroorat",
            ),
            "unused_inventory": ("unused stock", "अप्रयुक्त स्टॉक", "bacha stock"),
            "physical_shortage": ("physical shortage", "भौतिक कमी", "stock ki kami"),
        }
        sides = {
            "before": ("before", "पहले", "pehle"),
            "after": ("after", "बाद में", "baad mein"),
            "delta": ("change", "बदलाव", "badlaav"),
        }
        label = (
            local(labels.get(name, (name, name, name)), language)
            + " "
            + local(sides[side], language)
        )
    return f"{fact.subject_id}: {label} = {value} {fact.unit}{resource} [{fact.basis}]."


class DeterministicFallbackProvider:
    def plan(self, context: BuiltContext) -> ExplanationPlan | None:
        facts = context.facts()
        if not facts:
            return None
        actions = [
            PlannedAction(action=action, evidence_ids=list(refs[:1]))
            for action, refs in context.allowed_actions.items()
            if action != "VERIFY_DATA"
        ]
        if not actions:
            actions = [PlannedAction(action="VERIFY_DATA", evidence_ids=[facts[0].evidence_id])]
        return ExplanationPlan(
            summary_evidence_ids=[f.evidence_id for f in facts[:2]],
            key_finding_evidence_ids=[f.evidence_id for f in facts[:8]],
            recommendations=actions[:5],
        )
