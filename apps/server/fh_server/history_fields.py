"""Simulation history on the real field maps (팀장 12/02 11:24: one map per site, no simulation copies).

Only the offline history path (runs.map_proof / fixed_scenario with offline_static=True, written by
sim_history.write_run with HISTORY_DEVICE) uses this table. Each approved HUMAN UI1 map is paired by its
image bytes with the MuJoCo world that was driven on it. The worlds use the map's own metres (identity
transform): rehearsal-1202/patrol/assets/ui1-patrol-* are cropped windows of these maps, and factory-site
shares the yard's metres (ui1_factory.registered_yards). Live runs keep their existing map checks.
"""

# image_sha256 of the approved HUMAN map version -> (MuJoCo world id, floor key, (origin_x, origin_y, resolution,
# width, height) of that version). The same picture approved again with another origin or scale is not this world
# (its metres differ), so the geometry must match too (Codex 12/03 반려).
FIELD_WORLDS = {
    bytes.fromhex(key): value for key, value in {
        '03d855d8ac26d610de1357bb0b7b44b3a4dec501e5654912e3a755a06ecaa727': ('factory_site', 'f1', (-7.142857142857143, -565.7142857142857, 0.2857142857142857, 3200, 2000)),
        '84736a23805274cf81ce774186c5fccb17445084cdc3bda07e89dbf675ec076c': ('ui1_patrol_factory_inside', 'f1', (0, -175, 0.1, 2400, 1750)),
        '942451a704643ef87f410cbdc45edef230a2d1d5b90e5be8f6a21db510949692': ('ui1_patrol_factory_roof', 'f1', (0, -120, 0.1, 1500, 1200)),
        'e1d66e96eb2c42a54e9d076ce68b96a30bd30f3d63b2d809ea595b9508e28096': ('ui1_patrol_tunnel_a', 'f1', (0, 0, 0.1, 2100, 310)),
        'd13214c777b1eeabac7bd555ac07f46755a4c8be7e67d9cd17d553e6cda27e57': ('ui1_patrol_tunnel_b', 'f1', (0, 0, 0.1, 2080, 460)),
        'f03a772d85c4c44770e36f6e51ceadf62f897af3b197cbdb9767a2ccd6c1064c': ('ui1_patrol_overseas_ground', 'f1', (0, -1000, 0.5, 3200, 2000)),
        '5eabb4ba5be8c4b5ac69d208705a6defef71fcddbabad6e3165131aa4d942186': ('ui1_patrol_overseas_pipes', 'f1', (0, -1000, 0.5, 3200, 2000)),
        '1f97d84a158c375e417574569c6802f14faa772c4c935ed157c3388eb1e006d9': ('ui1_patrol_arena', 'f1', (0, -90, 0.1, 1270, 900)),
    }.items()
}


def field_world(floor, version, upload):
    """(world, floor key) when this is a current approved HUMAN field map listed above, else None."""
    if (floor is None or version is None or upload is None or floor.archived_at is not None
            or floor.approved_version_id != version.id or version.status != 'APPROVED'
            or floor.provenance != 'HUMAN' or version.provenance != 'HUMAN' or upload.provenance != 'HUMAN'
            or upload.png_sha256 != version.image_sha256
            or (upload.width, upload.height) != (version.width, version.height)):
        return None
    listed = FIELD_WORLDS.get(version.image_sha256)
    if listed is None or len(listed) != 3:
        return None
    ox, oy, res, width, height = listed[2]
    if ((version.width, version.height) != (width, height) or abs(version.resolution - res) > 1e-9
            or abs(version.origin_x - ox) > 1e-6 or abs(version.origin_y - oy) > 1e-6):
        return None
    return listed[:2]
