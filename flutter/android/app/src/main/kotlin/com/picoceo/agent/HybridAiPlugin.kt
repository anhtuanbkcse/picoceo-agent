package com.picoceo.agent

import android.content.Context
import android.content.pm.ApplicationInfo
import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.ai.GenerativeModel
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.ai
import com.google.firebase.ai.ondevice.DownloadStatus
import com.google.firebase.ai.ondevice.FirebaseAIOnDevice
import com.google.firebase.ai.ondevice.OnDeviceModelStatus
import com.google.firebase.ai.type.FirebaseAIOnDeviceInvalidRequestException
import com.google.firebase.ai.type.FirebaseAIOnDeviceNotAvailableException
import com.google.firebase.ai.type.FirebaseAIOnDeviceUnknownException
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.InvalidAPIKeyException
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.QuotaExceededException
import com.google.firebase.ai.type.RequestTimeoutException
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.ServiceDisabledException
import com.google.firebase.ai.type.generationConfig
import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/**
 * Firebase AI Logic hybrid inference for Flutter.
 *
 *  MethodChannel "picoceo/hybrid_ai":
 *    status   → "unavailable" | "downloadable" | "downloading" | "available" | "unknown"
 *    generate({system, prompt, schema, mode}) → {text, source: "on_device"|"in_cloud", ms, schema: bool}
 *  EventChannel "picoceo/hybrid_ai/download": {state: started|progress|completed|failed, bytes, error}
 *
 * The on-device model is single-turn only; the Dart side folds the conversation
 * into each prompt. System text is folded into the prompt too, so both the
 * on-device and cloud paths see identical input.
 */
@OptIn(PublicPreviewAPI::class)
class HybridAiPlugin(private val context: Context, messenger: BinaryMessenger) :
    MethodChannel.MethodCallHandler, EventChannel.StreamHandler {

    companion object {
        private const val TAG = "HybridAi"
        const val CLOUD_MODEL = "gemini-3.5-flash-lite"
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val method = MethodChannel(messenger, "picoceo/hybrid_ai")
    private val download = EventChannel(messenger, "picoceo/hybrid_ai/download")
    private var downloadJob: Job? = null
    private var appCheckInstalled = false
    private val models = HashMap<String, GenerativeModel>()

    init {
        method.setMethodCallHandler(this)
        download.setStreamHandler(this)
    }

    fun dispose() {
        method.setMethodCallHandler(null)
        download.setStreamHandler(null)
        scope.cancel()
    }

    // ---------------------------------------------------------------- setup

    private fun firebaseReady(): Boolean = FirebaseApp.getApps(context).isNotEmpty()

    /** App Check must be installed before the first AI call. */
    private fun ensureAppCheck() {
        if (appCheckInstalled) return
        val debuggable = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        val factory = if (debuggable) DebugAppCheckProviderFactory.getInstance()
        else PlayIntegrityAppCheckProviderFactory.getInstance()
        FirebaseAppCheck.getInstance().installAppCheckProviderFactory(factory)
        appCheckInstalled = true
        Log.i(TAG, "App Check installed (${if (debuggable) "debug" else "play integrity"})")
    }

    private fun parseMode(s: String?): InferenceMode = when (s) {
        "only_on_device" -> InferenceMode.ONLY_ON_DEVICE
        "only_in_cloud" -> InferenceMode.ONLY_IN_CLOUD
        "prefer_in_cloud" -> InferenceMode.PREFER_IN_CLOUD
        else -> InferenceMode.PREFER_ON_DEVICE
    }

    private fun model(mode: InferenceMode, modeKey: String, schemaJson: String?): GenerativeModel {
        val key = "$modeKey|${schemaJson ?: ""}"
        models[key]?.let { return it }
        val schema = schemaJson?.let { runCatching { jsonToSchema(JSONObject(it)) }.getOrNull() }
        val config = generationConfig {
            temperature = 0.3f
            maxOutputTokens = 512
            if (schema != null) {
                responseMimeType = "application/json"
                responseSchema = schema
            }
        }
        val m = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
            modelName = CLOUD_MODEL,
            generationConfig = config,
            onDeviceConfig = OnDeviceConfig(mode = mode, maxOutputTokens = 512, temperature = 0.3f),
        )
        models[key] = m
        return m
    }

    // ------------------------------------------------------------- channels

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "status" -> scope.launch {
                try {
                    if (!firebaseReady()) return@launch result.success("unknown")
                    result.success(statusName(FirebaseAIOnDevice.checkStatus()))
                } catch (t: Throwable) {
                    Log.w(TAG, "checkStatus failed", t)
                    result.success("unavailable")
                }
            }
            "generate" -> generate(call, result)
            else -> result.notImplemented()
        }
    }

    private fun statusName(s: OnDeviceModelStatus): String = when (s) {
        OnDeviceModelStatus.AVAILABLE -> "available"
        OnDeviceModelStatus.DOWNLOADABLE -> "downloadable"
        OnDeviceModelStatus.DOWNLOADING -> "downloading"
        OnDeviceModelStatus.UNAVAILABLE -> "unavailable"
        else -> "unknown"
    }

    private fun generate(call: MethodCall, result: MethodChannel.Result) {
        val system = call.argument<String>("system") ?: ""
        val prompt = call.argument<String>("prompt") ?: ""
        val schema = call.argument<String>("schema")?.takeIf { it.isNotBlank() }
        val modeKey = call.argument<String>("mode") ?: "prefer_on_device"
        val mode = parseMode(modeKey)
        if (!firebaseReady()) {
            result.error("firebase_not_ready", "Firebase is not initialized", null)
            return
        }
        scope.launch {
            val text = if (system.isBlank()) prompt else "$system\n\n$prompt"
            val t0 = System.nanoTime()
            try {
                ensureAppCheck()
                val out = try {
                    run(mode, modeKey, schema, text)
                } catch (e: Throwable) {
                    val code = errorCode(e)
                    when {
                        // On-device rejected the structured-output schema → prompt-instructed JSON.
                        schema != null && (code == "invalid_request" || code == "structured_output") -> {
                            Log.w(TAG, "retrying without schema: ${e.message}")
                            run(mode, modeKey, null, text)
                        }
                        // Hybrid: on-device busy / quota / unavailable → cloud (only when privacy allows).
                        mode == InferenceMode.PREFER_ON_DEVICE &&
                            (code == "busy" || code == "quota" || code == "not_available") -> {
                            Log.w(TAG, "on-device failed ($code), falling back to cloud")
                            run(InferenceMode.ONLY_IN_CLOUD, "only_in_cloud", schema, text)
                        }
                        else -> throw e
                    }
                }
                out["ms"] = (System.nanoTime() - t0) / 1_000_000
                result.success(out)
            } catch (e: Throwable) {
                Log.w(TAG, "generate failed", e)
                val code = errorCode(e)
                result.error(
                    if (code == "not_available" && mode == InferenceMode.ONLY_ON_DEVICE) "on_device_only_unavailable" else code,
                    e.message ?: e.javaClass.simpleName,
                    null,
                )
            }
        }
    }

    private suspend fun run(mode: InferenceMode, modeKey: String, schema: String?, text: String): HashMap<String, Any> {
        val response = model(mode, modeKey, schema).generateContent(text)
        val source = if (response.inferenceSource == InferenceSource.ON_DEVICE) "on_device" else "in_cloud"
        return hashMapOf("text" to (response.text ?: ""), "source" to source, "schema" to (schema != null))
    }

    override fun onListen(arguments: Any?, events: EventChannel.EventSink) {
        downloadJob?.cancel()
        downloadJob = scope.launch {
            try {
                if (!firebaseReady()) {
                    events.error("firebase_not_ready", "Firebase is not initialized", null)
                    return@launch
                }
                FirebaseAIOnDevice.download().collect { st ->
                    when (st) {
                        is DownloadStatus.DownloadStarted -> events.success(mapOf("state" to "started", "bytes" to 0L))
                        is DownloadStatus.DownloadInProgress ->
                            events.success(mapOf("state" to "progress", "bytes" to st.totalBytesDownloaded))
                        is DownloadStatus.DownloadCompleted -> events.success(mapOf("state" to "completed", "bytes" to 0L))
                        is DownloadStatus.DownloadFailed ->
                            events.success(mapOf("state" to "failed", "error" to (st.exception.message ?: "download failed")))
                        else -> {}
                    }
                }
                events.endOfStream()
            } catch (t: Throwable) {
                Log.w(TAG, "download failed", t)
                events.success(mapOf("state" to "failed", "error" to (t.message ?: t.javaClass.simpleName)))
                events.endOfStream()
            }
        }
    }

    override fun onCancel(arguments: Any?) {
        // Keep the system download going; just stop reporting progress.
        downloadJob?.cancel()
        downloadJob = null
    }

    // ---------------------------------------------------------------- errors

    /** ML Kit GenAiException.ErrorCode names, resolved by reflection (transitive dependency). */
    private val genAiCodes: Map<Int, String> by lazy {
        runCatching {
            Class.forName("com.google.mlkit.genai.common.GenAiException\$ErrorCode").fields
                .filter { it.type == Int::class.javaPrimitiveType }
                .associate { it.getInt(null) to it.name }
        }.getOrDefault(emptyMap())
    }

    private fun genAiCode(e: Throwable): String? {
        var c: Throwable? = e
        var depth = 0
        while (c != null && depth++ < 8) {
            if (c.javaClass.name == "com.google.mlkit.genai.common.GenAiException") {
                val code = runCatching { c.javaClass.getMethod("getErrorCode").invoke(c) as Int }.getOrNull()
                return code?.let { genAiCodes[it] ?: "CODE_$it" }
            }
            c = c.cause
        }
        return null
    }

    private fun errorCode(e: Throwable): String {
        when (genAiCode(e)) {
            "BUSY" -> return "busy"
            "PER_APP_BATTERY_USE_QUOTA_EXCEEDED" -> return "quota"
            "NOT_AVAILABLE", "NOT_SUPPORTED", "AICORE_INCOMPATIBLE", "NEEDS_SYSTEM_UPDATE",
            "NOT_ENOUGH_DISK_SPACE", "BACKGROUND_USE_BLOCKED" -> return "not_available"
            "STRUCTURED_OUTPUT_REQUEST_ERROR", "STRUCTURED_OUTPUT_RESPONSE_ERROR",
            "STRUCTURED_OUTPUT_MAX_TOKENS_ERROR" -> return "structured_output"
            "REQUEST_TOO_LARGE" -> return "too_large"
        }
        return when (e) {
            is FirebaseAIOnDeviceNotAvailableException -> "not_available"
            is FirebaseAIOnDeviceInvalidRequestException -> "invalid_request"
            is FirebaseAIOnDeviceUnknownException -> "on_device_error"
            is QuotaExceededException -> "quota"
            is RequestTimeoutException -> "network"
            is InvalidAPIKeyException, is ServiceDisabledException -> "config"
            else -> {
                val m = (e.message ?: "").lowercase()
                when {
                    "app check" in m || "appcheck" in m -> "app_check"
                    "unable to resolve host" in m || "network" in m -> "network"
                    else -> "unknown"
                }
            }
        }
    }

    // ---------------------------------------------------------------- schema

    /** Converts the shared JSON-schema subset (object/array/string/integer/number/boolean/enum) to [Schema]. */
    private fun jsonToSchema(j: JSONObject): Schema {
        val enumValues = j.optJSONArray("enum")
        if (enumValues != null) return Schema.enumeration(enumValues.strings())
        return when (j.optString("type")) {
            "object" -> {
                val props = j.optJSONObject("properties") ?: JSONObject()
                val required = j.optJSONArray("required")?.strings()?.toSet() ?: emptySet()
                val map = LinkedHashMap<String, Schema>()
                for (k in props.keys()) map[k] = jsonToSchema(props.getJSONObject(k))
                Schema.obj(map, optionalProperties = map.keys.filter { it !in required })
            }
            "array" -> Schema.array(jsonToSchema(j.optJSONObject("items") ?: JSONObject("{\"type\":\"string\"}")))
            "integer" -> Schema.integer()
            "number" -> Schema.double()
            "boolean" -> Schema.boolean()
            else -> Schema.string()
        }
    }

    private fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
}
