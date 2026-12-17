package com.example.localization

import com.example.domain.AppLanguage

object TransliterationHelper {
    private val hindiMarathiMap = mapOf(
        "dr." to "डॉ.",
        "dr" to "डॉ.",
        "doctor" to "डॉक्टर",
        "ramesh" to "रमेश",
        "suresh" to "सुरेश",
        "rajesh" to "राजेश",
        "rahul" to "राहुल",
        "amit" to "अमित",
        "priya" to "प्रिया",
        "pooja" to "पूजा",
        "anjali" to "अंजलि",
        "sunil" to "सुनील",
        "anil" to "अनिल",
        "kumar" to "कुमार",
        "sharma" to "शर्मा",
        "patil" to "पाटील",
        "deshmukh" to "देशमुख",
        "kulkarni" to "कुलकर्णी",
        "joshi" to "जोशी",
        "patel" to "पटेल",
        "reddy" to "रेड्डी",
        "rao" to "राव",
        "kulkarni" to "कुलकर्णी",
        "kiran" to "किरण",
        "vijay" to "विजय",
        "ashok" to "अशोक",
    )

    private val kannadaMap = mapOf(
        "dr." to "ಡಾ.",
        "dr" to "ಡಾ.",
        "doctor" to "ಡಾಕ್ಟರ್",
        "ramesh" to "ರಮೇಶ್",
        "suresh" to "ಸುರೇಶ್",
        "rajesh" to "ರಾಜೇಶ್",
        "rahul" to "ರಾಹುಲ್",
        "amit" to "ಅಮಿತ್",
        "priya" to "ಪ್ರಿಯಾ",
        "pooja" to "ಪೂಜಾ",
        "anjali" to "ಅಂಜಲಿ",
        "sunil" to "ಸುನಿಲ್",
        "anil" to "ಅನಿಲ್",
        "kumar" to "ಕುಮಾರ್",
        "sharma" to "ಶರ್ಮಾ",
        "patil" to "ಪಾಟೀಲ್",
        "deshmukh" to "ದೇಶಮುಖ್",
        "kulkarni" to "ಕುಲಕರ್ಣಿ",
        "joshi" to "ಜೋಷಿ",
        "patel" to "ಪಟೇಲ್",
        "reddy" to "ರೆಡ್ಡಿ",
        "rao" to "ರಾವ್",
        "kiran" to "ಕಿರಣ್",
        "vijay" to "ವಿಜಯ್",
        "ashok" to "ಅಶೋಕ್",
    )

    fun transliterate(name: String, language: AppLanguage): String {
        if (name.isBlank() || language == AppLanguage.ENGLISH) return name
        val words = name.split(Regex("\\s+"))
        val map = when (language) {
            AppLanguage.HINDI, AppLanguage.MARATHI -> hindiMarathiMap
            AppLanguage.KANNADA -> kannadaMap
            else -> emptyMap()
        }
        return words.joinToString(" ") { word ->
            val cleanKey = word.lowercase().replace(Regex("[^a-z.]"), "")
            map[cleanKey] ?: phoneticFallback(word, language)
        }
    }

    private fun phoneticFallback(word: String, language: AppLanguage): String {
        if (word.equals("Dr.", true) || word.equals("Dr", true)) {
            return when (language) {
                AppLanguage.KANNADA -> "ಡಾ."
                else -> "डॉ."
            }
        }
        return word
    }
}
