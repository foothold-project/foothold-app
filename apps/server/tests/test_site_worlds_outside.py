"""Field-map worlds (site_*) come from the outside catalogue FH_SIM_MAPS_DIR/worlds.json, never the public repo."""
import hashlib
import json

import pytest

from apps.server.fh_server import sim_maps
from apps.server.fh_server.map_files import gray_png


def write_world(folder, world_id):
    maps = folder / world_id / 'maps'
    maps.mkdir(parents=True)
    png = gray_png(4, 3, bytes([254]) * 12)
    (maps / 'f1.png').write_bytes(png)
    (maps / 'f1.yaml').write_text('image: f1.png\nmode: trinary\nresolution: 0.1\norigin: [1.0, -2.0, 0.0]\n'
                                  'negate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n')
    (maps / 'metadata.json').write_text(json.dumps(dict(resolution=.1, origin=[1.0, -2.0, 0.0], size_pixels=[4, 3],
        floors=dict(f1=dict(floor_z=0.0, image_sha256=hashlib.sha256(png).hexdigest())))))
    entry = dict(world_id=world_id, floor_id='f1', building_id=world_id, name='outside', floor_name='f1', level=1,
                 floor_z=0.0, gt_map=f'{world_id}/maps/f1.yaml', map_metadata=f'{world_id}/maps/metadata.json')
    (folder / 'worlds.json').write_text(json.dumps(dict(schema='simmgr_static_worlds/1', worlds={world_id + '/f1': entry})))
    return png


def test_outside_site_world_joins_the_packaged_catalogue(tmp_path, monkeypatch):
    monkeypatch.delenv('FH_SIM_MAPS_DIR', raising=False)
    packaged = {(e['world_id'], e['floor_id']) for e, *_ in sim_maps.load_worlds(sim_maps.WORLD_FOLDER)}
    assert not any(world.startswith('site_') for world, _ in packaged)  # boards stay out of the public repo
    png = write_world(tmp_path, 'site_tunnel_a')
    monkeypatch.setenv('FH_SIM_MAPS_DIR', str(tmp_path))
    rows = {(e['world_id'], e['floor_id']): (meta, image) for e, meta, image, *_ in sim_maps.load_worlds(sim_maps.WORLD_FOLDER)}
    assert set(rows) == packaged | {('site_tunnel_a', 'f1')}
    meta, image = rows['site_tunnel_a', 'f1']
    assert image == png and meta['origin'] == [1.0, -2.0, 0.0] and meta['connected_gt']['world_id'] == 'site_tunnel_a'
    root, entry = sim_maps.catalogue_entries()['site_tunnel_a/f1']
    assert root == tmp_path.resolve() and entry['gt_map'] == 'site_tunnel_a/maps/f1.yaml'
    # A folder MuJoCo reads without a catalogue (8830 obstacle_arena today) adds nothing.
    monkeypatch.setenv('FH_SIM_MAPS_DIR', str(tmp_path / 'site_tunnel_a'))
    assert 'site_tunnel_a/f1' not in sim_maps.catalogue_entries()


def test_outside_catalogue_cannot_replace_a_packaged_world(tmp_path, monkeypatch):
    write_world(tmp_path, 'factory_site')
    monkeypatch.setenv('FH_SIM_MAPS_DIR', str(tmp_path))
    with pytest.raises(ValueError, match='site_'):
        sim_maps.load_worlds(sim_maps.WORLD_FOLDER)
