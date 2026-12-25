package com.example.ui.marketplace

import com.example.util.tr
import com.example.ui.components.textHeight
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.model.Product
import com.example.util.DeliveryZones

/** One line of the seller's delivery price list: a state (or "all other states") and its fee. */
class ZoneRow(state: String, fee: String) {
    var state by mutableStateOf(state)
    var fee by mutableStateOf(fee)
}

private fun feeText(v: Double): String = if (v == v.toLong().toDouble()) v.toLong().toString() else v.toString()

/** Starting rows for the editor: the product's saved prices, or one line "all states" with its old single fee. */
fun zoneRowsFor(product: Product?): SnapshotStateList<ZoneRow> {
    val rows = mutableStateListOf<ZoneRow>()
    val zones = DeliveryZones.parse(product?.deliveryZonesJson.orEmpty())
    if (zones.isEmpty()) {
        // An existing (old) listing keeps its single fee for all states; a new listing starts empty.
        if (product != null) rows.add(ZoneRow(DeliveryZones.OTHER_STATES, feeText(product.deliveryFeeNgn))) else rows.add(ZoneRow("", ""))
    } else {
        zones.forEach { (s, f) -> rows.add(ZoneRow(s, feeText(f))) }
    }
    return rows
}

/** Checks the rows. Returns the price list, or an error message to show to the seller. */
fun validateZoneRows(rows: List<ZoneRow>): Pair<Map<String, Double>?, String?> {
    if (rows.isEmpty()) return null to "Add at least one place you deliver to."
    val out = LinkedHashMap<String, Double>()
    for (r in rows) {
        if (r.state.isBlank()) return null to "Choose the place for every delivery line."
        val fee = r.fee.trim().toDoubleOrNull()
        if (fee == null || !fee.isFinite() || fee < 0.0 || fee > 500_000.0) {
            return null to "Enter a delivery fee for every line (0 if free)."
        }
        if (out.containsKey(r.state)) return null to "A place appears twice. Remove the repeated line."
        out[r.state] = fee
    }
    return out to null
}

private fun label(state: String) = when (state) {
    "" -> tr("Choose place")
    DeliveryZones.OTHER_STATES -> tr("All other states")
    else -> state
}

/**
 * The seller picks the places they deliver to and sets a price for each.
 * Buyers from a place that is not on the list cannot order the item.
 */
@Composable
fun DeliveryZonesEditor(
    rows: SnapshotStateList<ZoneRow>,
    error: String?,
    colors: TextFieldColors,
    modifier: Modifier = Modifier
) {
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(tr("Delivery prices"), fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold, fontSize = 14.sp)
        Text(
            tr("Choose the places you deliver to and the price for each. Buyers from other places cannot order this item."),
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
        rows.forEachIndexed { index, row ->
            var open by remember { mutableStateOf(false) }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Box(modifier = Modifier.weight(1.1f)) {
                    OutlinedButton(
                        onClick = { open = true },
                        modifier = Modifier.fillMaxWidth().textHeight(56.dp),
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 10.dp)
                    ) {
                        Text(
                            label(row.state), maxLines = 1, fontSize = 13.sp,
                            modifier = Modifier.weight(1f),
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Icon(Icons.Default.ArrowDropDown, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                        val used = rows.filter { it !== row }.map { it.state }.toSet()
                        (listOf(DeliveryZones.OTHER_STATES) + DeliveryZones.STATES)
                            .filter { it !in used }
                            .forEach { s ->
                                DropdownMenuItem(
                                    text = { Text(label(s)) },
                                    onClick = { row.state = s; open = false }
                                )
                            }
                    }
                }
                OutlinedTextField(
                    value = row.fee,
                    onValueChange = { raw ->
                        val c = raw.replace(",", "")
                        if (c.length <= 9 && c.count { it == '.' } <= 1 && c.all { it.isDigit() || it == '.' }) row.fee = c
                    },
                    label = { Text(tr("Fee")) },
                    prefix = { Text("₦ ") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    modifier = Modifier.weight(0.9f),
                    shape = RoundedCornerShape(12.dp),
                    colors = colors,
                    singleLine = true
                )
                if (rows.size > 1) {
                    IconButton(onClick = { rows.removeAt(index) }) {
                        Icon(Icons.Default.Close, contentDescription = tr("Remove"))
                    }
                }
            }
        }
        TextButton(
            onClick = {
                val used = rows.map { it.state }.toSet()
                val next = (DeliveryZones.STATES + DeliveryZones.OTHER_STATES).firstOrNull { it !in used }
                if (next != null) rows.add(ZoneRow("", rows.lastOrNull()?.fee ?: ""))
            },
            contentPadding = PaddingValues(horizontal = 4.dp)
        ) {
            Icon(Icons.Default.Add, null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(4.dp))
            Text(tr("Add another place"))
        }
        if (error != null) Text(tr(error), color = Color(0xFFDC2626), fontSize = 12.sp)
    }
}
