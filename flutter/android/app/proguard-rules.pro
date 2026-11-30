# Release shrinking for PICOCEO Agent.
# The native hybrid-AI bridge is called from Dart over a platform channel, and
# the Firebase AI Logic / on-device SDKs use reflection for their request and
# response models: keep them intact.
-keep class com.picoceo.agent.** { *; }
-keep class com.google.firebase.ai.** { *; }
-keep class com.google.mlkit.genai.** { *; }
-keep class com.google.ai.edge.** { *; }
-keepattributes Signature, *Annotation*, InnerClasses, EnclosingMethod
-dontwarn com.google.firebase.ai.**
-dontwarn com.google.mlkit.genai.**
-dontwarn com.google.ai.edge.**
-dontwarn com.google.android.play.core.**
