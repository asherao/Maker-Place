package app.makerplace.boox

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Base64
import android.webkit.MimeTypeMap
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/**
 * File operations inside a user-picked folder tree (SAF), addressed by
 * slash-separated relative paths — the exact layout the web/desktop folder
 * backend uses. Implemented directly on DocumentsContract so the manual
 * sandbox build needs no AndroidX. Every operation is fail-soft: errors
 * return null/false/empty instead of throwing across the JS bridge.
 */
class FolderStore(private val resolver: ContentResolver) {

    @Volatile var treeUri: Uri? = null

    private fun rootDocId(): String? =
        treeUri?.let { DocumentsContract.getTreeDocumentId(it) }

    private fun docUri(docId: String): Uri =
        DocumentsContract.buildDocumentUriUsingTree(treeUri!!, docId)

    private data class Child(val docId: String, val name: String, val mime: String, val mtime: Long, val size: Long = -1L)

    private fun children(parentDocId: String): List<Child> {
        val out = ArrayList<Child>()
        val uri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri!!, parentDocId)
        val cols = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
            DocumentsContract.Document.COLUMN_SIZE
        )
        resolver.query(uri, cols, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                out.add(
                    Child(
                        c.getString(0) ?: continue,
                        c.getString(1) ?: "",
                        c.getString(2) ?: "",
                        if (c.isNull(3)) -1L else c.getLong(3),
                        if (c.columnCount > 4 && !c.isNull(4)) c.getLong(4) else -1L
                    )
                )
            }
        }
        return out
    }

    /** Resolve rel path to a Child (or the root pseudo-child for ""). */
    private fun resolve(rel: String): Child? {
        val root = rootDocId() ?: return null
        if (rel.isEmpty()) return Child(root, rootName() ?: "", DocumentsContract.Document.MIME_TYPE_DIR, -1L)
        var cur = root
        val parts = rel.split('/').filter { it.isNotEmpty() }
        for ((i, part) in parts.withIndex()) {
            val hit = children(cur).firstOrNull { it.name == part } ?: return null
            if (i == parts.lastIndex) return hit
            if (hit.mime != DocumentsContract.Document.MIME_TYPE_DIR) return null
            cur = hit.docId
        }
        return null
    }

    /** Resolve/create the parent directory docId for rel; returns parent to leaf name. */
    private fun parentFor(rel: String, create: Boolean): Pair<String, String>? {
        val root = rootDocId() ?: return null
        val parts = rel.split('/').filter { it.isNotEmpty() }
        if (parts.isEmpty()) return null
        var cur = root
        for (part in parts.dropLast(1)) {
            val hit = children(cur).firstOrNull { it.name == part }
            cur = when {
                hit == null -> {
                    if (!create) return null
                    createDoc(cur, part, DocumentsContract.Document.MIME_TYPE_DIR) ?: return null
                }
                hit.mime == DocumentsContract.Document.MIME_TYPE_DIR -> hit.docId
                else -> return null
            }
        }
        return cur to parts.last()
    }

    private fun createDoc(parentDocId: String, name: String, mime: String): String? {
        val uri = DocumentsContract.createDocument(resolver, docUri(parentDocId), mime, name)
            ?: return null
        var docId = DocumentsContract.getDocumentId(uri)
        // Some providers append an extension derived from the MIME type;
        // rename back so the on-disk layout stays identical to desktop/web.
        val actual = displayName(docId)
        if (actual != null && actual != name) {
            try {
                val renamed = DocumentsContract.renameDocument(resolver, uri, name)
                if (renamed != null) docId = DocumentsContract.getDocumentId(renamed)
            } catch (e: Exception) { /* keep provider name; caller still gets a docId */ }
        }
        return docId
    }

    private fun displayName(docId: String): String? {
        resolver.query(
            docUri(docId),
            arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null
        )?.use { c -> if (c.moveToFirst()) return c.getString(0) }
        return null
    }

    /**
     * Document Uri for an existing relative path (Boox tag: hand the
     * stored .note to BOOX Notes via a VIEW intent with a read
     * grant). Null when no folder is picked or the file is absent
     * (e.g. not synced to this device yet).
     */
    fun documentUriFor(rel: String): Uri? {
        if (treeUri == null || rel.isEmpty()) return null
        return try {
            val hit = resolve(rel) ?: return null
            if (hit.mime == DocumentsContract.Document.MIME_TYPE_DIR) null
            else docUri(hit.docId)
        } catch (e: Exception) { null }
    }

    fun rootName(): String? {
        val root = rootDocId() ?: return null
        return try { displayName(root) } catch (e: Exception) { null }
    }

    fun isConnected(): Boolean {
        if (treeUri == null) return false
        return try { rootName() != null } catch (e: Exception) { false }
    }

    fun listDirJson(rel: String): String {
        return try {
            val dir = resolve(rel) ?: return "[]"
            if (dir.mime != DocumentsContract.Document.MIME_TYPE_DIR) return "[]"
            val arr = JSONArray()
            for (ch in children(dir.docId)) {
                arr.put(
                    JSONObject()
                        .put("name", ch.name)
                        .put(
                            "kind",
                            if (ch.mime == DocumentsContract.Document.MIME_TYPE_DIR) "directory" else "file"
                        )
                        // Additive: older web builds ignore it; orphan
                        // bitmap cleanup uses it for count/size.
                        .put("size", ch.size)
                )
            }
            arr.toString()
        } catch (e: Exception) { "[]" }
    }

    fun readBytes(rel: String): ByteArray? {
        return try {
            val f = resolve(rel) ?: return null
            if (f.mime == DocumentsContract.Document.MIME_TYPE_DIR) return null
            resolver.openInputStream(docUri(f.docId))?.use { input ->
                val buf = ByteArrayOutputStream()
                input.copyTo(buf)
                buf.toByteArray()
            }
        } catch (e: Exception) { null }
    }

    fun readText(rel: String): String? = readBytes(rel)?.toString(Charsets.UTF_8)

    fun readBase64(rel: String): String? =
        readBytes(rel)?.let { Base64.encodeToString(it, Base64.NO_WRAP) }

    fun fileMtime(rel: String): Long {
        return try { resolve(rel)?.mtime ?: -1L } catch (e: Exception) { -1L }
    }

    private fun mimeFor(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "json" -> "application/json"
            "tmp" -> "text/plain"
            "txt", "md" -> "text/plain"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "gif" -> "image/gif"
            "webp" -> "image/webp"
            "svg" -> "image/svg+xml"
            "zip" -> "application/zip"
            "3mf" -> "model/3mf"
            "stl" -> "model/stl"
            "obj" -> "text/plain"
            "step", "stp" -> "application/step"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                ?: "application/octet-stream"
        }
    }

    private fun writeToDoc(docId: String, bytes: ByteArray): Boolean {
        return try {
            resolver.openOutputStream(docUri(docId), "wt")?.use { it.write(bytes) }
            true
        } catch (e: Exception) { false }
    }

    /**
     * Write bytes at rel, creating parent dirs. Atomic-ish: write "<name>.tmp"
     * then rename over the target (SAF rename cannot replace, so the old file
     * is deleted just before the rename); any failure falls back to a direct
     * in-place write.
     */
    fun writeBytes(rel: String, bytes: ByteArray): Boolean {
        if (treeUri == null) return false
        return try {
            val (parent, name) = parentFor(rel, create = true) ?: return false
            val existing = children(parent).firstOrNull { it.name == name }
            // tmp + rename path
            val tmpName = "$name.tmp"
            children(parent).firstOrNull { it.name == tmpName }?.let {
                try { DocumentsContract.deleteDocument(resolver, docUri(it.docId)) } catch (e: Exception) {}
            }
            val tmpId = createDoc(parent, tmpName, "text/plain")
            if (tmpId != null && writeToDoc(tmpId, bytes)) {
                try {
                    if (existing != null) {
                        DocumentsContract.deleteDocument(resolver, docUri(existing.docId))
                    }
                    val renamed = DocumentsContract.renameDocument(resolver, docUri(tmpId), name)
                    if (renamed != null) return true
                } catch (e: Exception) { /* fall through to direct write */ }
                // rename failed: clean tmp, write directly below
                try { DocumentsContract.deleteDocument(resolver, docUri(tmpId)) } catch (e: Exception) {}
            }
            val target = children(parent).firstOrNull { it.name == name }
            val targetId = target?.docId ?: createDoc(parent, name, mimeFor(name)) ?: return false
            writeToDoc(targetId, bytes)
        } catch (e: Exception) { false }
    }

    fun writeText(rel: String, text: String): Boolean =
        writeBytes(rel, text.toByteArray(Charsets.UTF_8))

    fun writeBase64(rel: String, b64: String): Boolean {
        return try {
            writeBytes(rel, Base64.decode(b64, Base64.DEFAULT))
        } catch (e: Exception) { false }
    }

    fun deleteFile(rel: String): Boolean {
        return try {
            val f = resolve(rel) ?: return false
            DocumentsContract.deleteDocument(resolver, docUri(f.docId))
        } catch (e: Exception) { false }
    }

    fun mkdirs(rel: String): Boolean {
        if (treeUri == null) return false
        return try {
            val root = rootDocId() ?: return false
            var cur = root
            for (part in rel.split('/').filter { it.isNotEmpty() }) {
                val hit = children(cur).firstOrNull { it.name == part }
                cur = when {
                    hit == null -> createDoc(cur, part, DocumentsContract.Document.MIME_TYPE_DIR)
                        ?: return false
                    hit.mime == DocumentsContract.Document.MIME_TYPE_DIR -> hit.docId
                    else -> return false
                }
            }
            true
        } catch (e: Exception) { false }
    }
}
