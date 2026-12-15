package app.makerplace.boox

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

/**
 * Serves cached .note copies (cacheDir/boox-notes) to BOOX Notes for
 * the Boox tag when the source file does not live in the synced SAF
 * folder (browser-mode storage hands the bytes over as base64).
 * Hand-rolled because the manual build has no AndroidX FileProvider.
 * Not exported; the VIEW intent carries a per-URI read grant.
 */
class BooxNoteProvider : ContentProvider() {

    override fun onCreate(): Boolean = true

    private fun fileFor(uri: Uri): File? {
        val ctx = context ?: return null
        val name = uri.lastPathSegment ?: return null
        // Plain file names only — never let a URI walk out of the cache.
        if (name.contains('/') || name.contains('\\') || name.contains("..")) return null
        val dir = File(ctx.cacheDir, "boox-notes")
        val f = File(dir, name)
        return if (f.isFile) f else null
    }

    override fun getType(uri: Uri): String = "application/octet-stream"

    override fun query(
        uri: Uri, projection: Array<out String>?, selection: String?,
        selectionArgs: Array<out String>?, sortOrder: String?
    ): Cursor? {
        val f = fileFor(uri) ?: return null
        val cols = projection ?: arrayOf(
            OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE
        )
        val cursor = MatrixCursor(cols)
        val row = cols.map { col ->
            when (col) {
                OpenableColumns.DISPLAY_NAME -> f.name
                OpenableColumns.SIZE -> f.length()
                else -> null
            }
        }.toTypedArray()
        cursor.addRow(row)
        return cursor
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        val f = fileFor(uri) ?: throw FileNotFoundException(uri.toString())
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(
        uri: Uri, values: ContentValues?, selection: String?,
        selectionArgs: Array<out String>?
    ): Int = 0
}
