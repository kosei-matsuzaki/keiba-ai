"""Integration tests for ai.training.train_nn.

Uses a synthetic DB so the real keiba.db is never touched.
Runs with max_epochs=2 (or 1) to keep CI fast.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from sqlalchemy import create_engine

from ai.training.train_nn import train_nn
from tests.synthetic import make_synthetic_db


@pytest.fixture()
def syn_engine_small(tmp_path):
    """SQLite DB with 20 races, 8 horses per race, 180-day window."""
    db_file = tmp_path / "test_nn.db"
    engine = create_engine(f"sqlite:///{db_file}", future=True)
    make_synthetic_db(engine, n_races=20, n_horses_per_race=8, days_back=180, seed=7)
    yield engine, db_file
    engine.dispose()


# ---------------------------------------------------------------------------
# Main pipeline test: plackett_luce, 2 epochs
# ---------------------------------------------------------------------------


def test_train_nn_creates_artifacts(syn_engine_small, tmp_path, monkeypatch):
    """train_nn() creates model_dir with model.pt, meta.json, preprocessor.pkl."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file,
        train_end=None,
        valid_months=2,
        test_months=1,
        loss="plackett_luce",
        hidden_dim=16,
        embed_dim=8,
        n_heads=2,
        batch_size=4,
        max_epochs=2,
        learning_rate=1e-3,
        device="cpu",
        # Combo calibrators need >=100 samples per bet type, which the tiny
        # synthetic DB cannot provide.  Disable to keep the test fast.
    )

    model_dir = Path(result["model_dir"])
    assert model_dir.exists(), "model_dir does not exist"
    assert (model_dir / "model.pt").exists(), "model.pt not found"
    assert (model_dir / "meta.json").exists(), "meta.json not found"
    assert (model_dir / "preprocessor.pkl").exists(), "preprocessor.pkl not found"

    meta = json.loads((model_dir / "meta.json").read_text())
    assert meta.get("has_preprocessor") is True


def test_train_nn_target_arch_runs(syn_engine_small, tmp_path, monkeypatch):
    """target arch (per-race 履歴エンコーダ + odds-at-scoring head) を end-to-end で
    学習・評価できる。両者は常に有効 (gated フラグは廃止)。"""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file,
        train_end=None,
        valid_months=2,
        test_months=1,
        loss="plackett_luce",
        hidden_dim=16,
        embed_dim=8,
        n_heads=2,
        batch_size=4,
        max_epochs=2,
        device="cpu",
        persist=False,
        history_seq_len=10,
    )
    assert "test_ndcg1" in result
    assert "valid_ndcg3" in result
    # 評価は ROI と的中率で行う (ndcg は考慮しない方針に変更)
    assert "test_tansho_hit" in result
    assert "test_fukusho_hit" in result


def test_train_nn_target_arch_roi_loss(syn_engine_small, tmp_path, monkeypatch):
    """本番の目的関数 (ROI 系損失と valid_tansho_roi の監視) で target arch が動作する。"""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))
    result = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="log_growth", monitor="valid_tansho_roi",
        hidden_dim=16, embed_dim=8, n_heads=2, batch_size=4, max_epochs=2,
        device="cpu", persist=False, history_seq_len=10,
    )
    assert "test_tansho_roi" in result
    assert "test_tansho_hit" in result


def test_train_nn_persist_false_writes_nothing(syn_engine_small, tmp_path, monkeypatch):
    """persist=False returns metrics with model_dir=None and writes no model
    files nor a model_runs DB row (for sweeps / feature A-B)."""
    engine, db_file = syn_engine_small
    data_root = tmp_path / "data"
    monkeypatch.setenv("KEIBA_DATA_DIR", str(data_root))

    result = train_nn(
        db=db_file,
        train_end=None,
        valid_months=2,
        test_months=1,
        loss="plackett_luce",
        hidden_dim=16,
        embed_dim=8,
        n_heads=2,
        batch_size=4,
        max_epochs=2,
        device="cpu",
        persist=False,
    )

    # metrics returned, but no model dir
    assert result["model_dir"] is None
    assert "test_ndcg1" in result
    # no models/ artifacts written
    models_dir = data_root / "models"
    assert not models_dir.exists() or not any(models_dir.iterdir())
    # no model_runs row inserted into the (synthetic) DB
    from sqlalchemy import func, select

    from db.models.model_run import ModelRun
    from db.session import session_scope
    with session_scope(engine) as session:
        n_runs = session.scalar(select(func.count()).select_from(ModelRun))
    assert n_runs == 0


def test_train_nn_meta_json_structure(syn_engine_small, tmp_path, monkeypatch):
    """meta.json has the expected keys and model_type == 'nn'."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file,
        train_end=None,
        valid_months=2,
        test_months=1,
        loss="plackett_luce",
        hidden_dim=16,
        embed_dim=8,
        n_heads=2,
        batch_size=4,
        max_epochs=2,
        device="cpu",
    )

    meta = json.loads((Path(result["model_dir"]) / "meta.json").read_text())

    assert meta["model_type"] == "nn"
    assert "params" in meta
    assert "metrics" in meta
    assert "feature_columns" in meta
    assert "horse_feature_cols" in meta
    assert "race_feature_cols" in meta
    assert "loss_type" in meta
    assert meta["loss_type"] == "plackett_luce"

    # target arch: cat metadata + odds-head / history reconstruction info in meta
    assert "cat_metadata" in meta
    assert "n_transformer_layers" in meta["params"]
    assert "weight_decay" in meta["params"]
    # odds は head に入力し、履歴エンコーダは常に有効。serving での再構築に使用する dims が meta にある
    assert meta["odds_feat_dim"] == len(meta["odds_feature_cols"])
    assert meta["history_feat_dim"] > 0
    # 旧 gated フラグ / arch_version は廃止済み
    assert "arch_version" not in meta
    assert "use_odds_head" not in meta
    assert "use_history" not in meta

    # metrics must contain NDCG keys
    metrics = meta["metrics"]
    assert "ndcg1" in metrics
    assert "ndcg3" in metrics


def test_train_nn_return_dict_keys(syn_engine_small, tmp_path, monkeypatch):
    """Return dict from train_nn() has the expected keys."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file,
        train_end=None,
        valid_months=2,
        test_months=1,
        loss="plackett_luce",
        hidden_dim=16,
        embed_dim=8,
        n_heads=2,
        batch_size=4,
        max_epochs=2,
        device="cpu",
    )

    for key in ("model_dir", "valid_loss", "test_loss", "ndcg1", "ndcg3"):
        assert key in result, f"Missing key: {key}"

    assert Path(result["model_dir"]).exists()


# ---------------------------------------------------------------------------
def test_train_nn_small_batch(syn_engine_small, tmp_path, monkeypatch):
    """train_nn runs with batch_size=2 (edge case)."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file,
        train_end=None,
        valid_months=2,
        test_months=1,
        loss="plackett_luce",
        hidden_dim=16,
        embed_dim=8,
        n_heads=2,
        batch_size=2,
        max_epochs=2,
        device="cpu",
    )

    assert Path(result["model_dir"]).exists()
    assert (Path(result["model_dir"]) / "model.pt").exists()


# ---------------------------------------------------------------------------
# Temperature scaler integration tests
# ---------------------------------------------------------------------------


def test_train_nn_fits_temperature_scaler(syn_engine_small, tmp_path, monkeypatch):
    """train_nn() with default fit_temperature=True saves temperature_scaler.pkl
    and sets has_temperature_scaler=True in meta.json when valid set is non-empty.
    """
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file,
        train_end=None,
        valid_months=2,
        test_months=1,
        loss="plackett_luce",
        hidden_dim=16,
        embed_dim=8,
        n_heads=2,
        batch_size=4,
        max_epochs=2,
        device="cpu",
        fit_temperature=True,
    )

    model_dir = Path(result["model_dir"])
    assert (model_dir / "temperature_scaler.pkl").exists(), (
        "temperature_scaler.pkl was not saved"
    )

    meta = json.loads((model_dir / "meta.json").read_text())
    assert meta.get("has_temperature_scaler") is True, (
        f"has_temperature_scaler should be True, got: {meta.get('has_temperature_scaler')}"
    )

    # Verify the pickle loads and has expected attributes
    import pickle
    with (model_dir / "temperature_scaler.pkl").open("rb") as f:
        scaler = pickle.load(f)
    assert hasattr(scaler, "T_win"), "TemperatureScaler missing T_win"
    assert hasattr(scaler, "T_place"), "TemperatureScaler missing T_place"
    assert isinstance(scaler.T_win, float)
    assert isinstance(scaler.T_place, float)


def test_train_nn_no_fit_temperature(syn_engine_small, tmp_path, monkeypatch):
    """train_nn() with fit_temperature=False skips temperature scaler fitting."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file,
        train_end=None,
        valid_months=2,
        test_months=1,
        loss="plackett_luce",
        hidden_dim=16,
        embed_dim=8,
        n_heads=2,
        batch_size=4,
        max_epochs=2,
        device="cpu",
        fit_temperature=False,
    )

    model_dir = Path(result["model_dir"])
    assert not (model_dir / "temperature_scaler.pkl").exists(), (
        "temperature_scaler.pkl should not exist when fit_temperature=False"
    )

    meta = json.loads((model_dir / "meta.json").read_text())
    assert meta.get("has_temperature_scaler") is False, (
        f"has_temperature_scaler should be False, got: {meta.get('has_temperature_scaler')}"
    )


# ---------------------------------------------------------------------------
# Real-odds ROI monitor + log_growth betting loss (decision-focused)
# ---------------------------------------------------------------------------


def test_train_nn_roi_metrics_present(syn_engine_small, tmp_path, monkeypatch):
    """metrics dict exposes real-odds 単勝/複勝 ROI and the chosen monitor."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="plackett_luce", hidden_dim=16, embed_dim=8, n_heads=2,
        batch_size=4, max_epochs=2, device="cpu",
        monitor="valid_tansho_roi",
    )

    for key in ("valid_tansho_roi", "valid_fukusho_roi", "test_tansho_roi"):
        assert key in result, f"{key} missing from metrics"

    meta = json.loads((Path(result["model_dir"]) / "meta.json").read_text())
    assert meta.get("monitor") == "valid_tansho_roi"


def test_train_nn_log_growth_loss(syn_engine_small, tmp_path, monkeypatch):
    """train_nn() trains end-to-end with the log_growth betting loss."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="log_growth", hidden_dim=16, embed_dim=8, n_heads=2,
        batch_size=4, max_epochs=2, device="cpu",
        monitor="valid_tansho_roi",
    )

    model_dir = Path(result["model_dir"])
    assert (model_dir / "model.pt").exists()
    meta = json.loads((model_dir / "meta.json").read_text())
    assert meta.get("loss_type") == "log_growth"


def test_train_nn_invalid_monitor_raises(syn_engine_small, tmp_path, monkeypatch):
    """An unknown monitor name is rejected early."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    with pytest.raises(ValueError, match="Unknown monitor"):
        train_nn(
            db=db_file, train_end=None, valid_months=2, test_months=1,
            loss="plackett_luce", hidden_dim=16, embed_dim=8, n_heads=2,
            batch_size=4, max_epochs=1, device="cpu",
            monitor="valid_bogus",
        )


def test_train_nn_init_from_warm_start(syn_engine_small, tmp_path, monkeypatch):
    """Two-stage: PL pretrain → log_growth fine-tune via init_from warm-start."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    base = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="plackett_luce", hidden_dim=16, embed_dim=8, n_heads=2,
        batch_size=4, max_epochs=2, device="cpu",
    )

    tuned = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="log_growth", hidden_dim=16, embed_dim=8, n_heads=2,
        batch_size=4, max_epochs=2, device="cpu",
        monitor="valid_tansho_roi",
        init_from=Path(base["model_dir"]),
    )

    meta = json.loads((Path(tuned["model_dir"]) / "meta.json").read_text())
    assert meta["params"]["init_from"] == base["model_dir"]
    assert meta["loss_type"] == "log_growth"


def test_train_nn_combo_nll_loss(syn_engine_small, tmp_path, monkeypatch):
    """combo_nll trains end-to-end (calibration objective; no payouts needed)."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))
    result = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="combo_nll", combo_bet_type="all",
        hidden_dim=16, embed_dim=8, n_heads=2, batch_size=4, max_epochs=2,
        device="cpu", monitor="valid_ndcg3",
    )
    meta = json.loads((Path(result["model_dir"]) / "meta.json").read_text())
    assert meta["loss_type"] == "combo_nll"


def test_train_nn_multi_objective_loss(syn_engine_small, tmp_path, monkeypatch):
    """multi (log_growth + combo_weight·combo_nll) trains end-to-end."""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))
    result = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="multi", combo_weight=0.01,
        hidden_dim=16, embed_dim=8, n_heads=2, batch_size=4, max_epochs=2,
        device="cpu", monitor="valid_tansho_roi",
    )
    meta = json.loads((Path(result["model_dir"]) / "meta.json").read_text())
    assert meta["loss_type"] == "multi"
    assert meta["combo_weight"] == 0.01


# ---------------------------------------------------------------------------
# --odds-dropout: 学習中に限り head の odds をレース平均に置き換える (推論経路は変えない)
# ---------------------------------------------------------------------------


def test_apply_odds_dropout_flattens_whole_races():
    """p=1.0 では全レースの odds が *有効馬のみの* 平均に置き換わる。

    padding 位置を平均に含めると、頭数の少ないレースで基準がずれる。
    """
    import torch

    from ai.training.train_nn import apply_odds_dropout

    torch.manual_seed(0)
    odds = torch.randn(64, 5, 2)
    mask = torch.ones(64, 5, dtype=torch.bool)
    mask[:, 4] = False  # 1 頭は padding

    assert torch.equal(apply_odds_dropout(odds, mask, 0.0), odds)

    out = apply_odds_dropout(odds, mask, 1.0)
    valid = out[:, :4]
    assert torch.allclose(valid, valid[:, :1].expand_as(valid), atol=1e-6)
    assert torch.allclose(valid[:, 0], odds[:, :4].mean(1), atol=1e-6)

    out = apply_odds_dropout(odds, mask, 0.5)
    flattened = 1 - (out[:, :4] == odds[:, :4]).all(-1).all(-1).float().mean().item()
    assert 0.3 < flattened < 0.7


def test_train_nn_odds_dropout(syn_engine_small, tmp_path, monkeypatch):
    """--odds-dropout を指定しても学習が完了し、値が meta.json に記録される。"""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="log_growth", hidden_dim=16, embed_dim=8, n_heads=2,
        batch_size=4, max_epochs=2, device="cpu",
        monitor="valid_tansho_roi", odds_dropout=0.3,
    )

    meta = json.loads((Path(result["model_dir"]) / "meta.json").read_text())
    assert meta.get("odds_dropout") == 0.3


# ---------------------------------------------------------------------------
# --odds-route: odds を encoder / head のどちらに入力するか
# ---------------------------------------------------------------------------


def test_split_feature_cols_routes_odds():
    """head では odds を encoder から除外し、encoder では逆に odds を head へ渡さない。

    encoder / both では **列の並びを変えない**。categorical の位置は後段でこの
    リストから再計算するため、順序が変わると埋め込みとの対応がずれる。
    """
    from ai.training.train_nn import _split_feature_cols

    cols = ["distance", "post_position", "odds_win", "age", "popularity", "n_runners"]

    horse, race, odds = _split_feature_cols(cols, "head")
    assert odds == ["odds_win", "popularity"]
    assert "odds_win" not in horse and "popularity" not in horse

    horse_e, _, odds_e = _split_feature_cols(cols, "encoder")
    assert odds_e == []
    assert "odds_win" in horse_e and "popularity" in horse_e

    horse_b, _, odds_b = _split_feature_cols(cols, "both")
    assert odds_b == ["odds_win", "popularity"]
    assert "odds_win" in horse_b

    # 並びは元の all_feature_cols のまま (race 列のみを除外)
    assert horse_e == [c for c in cols if c not in race]
    assert horse_e == horse_b


def test_train_nn_odds_route_encoder(syn_engine_small, tmp_path, monkeypatch):
    """--odds-route encoder でも学習が完了し、列の分け方が meta.json に記録される。"""
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="log_growth", hidden_dim=16, embed_dim=8, n_heads=2,
        batch_size=4, max_epochs=2, device="cpu",
        monitor="valid_tansho_roi", odds_route="encoder",
    )

    meta = json.loads((Path(result["model_dir"]) / "meta.json").read_text())
    assert meta["odds_route"] == "encoder"
    # head には渡さないため odds_feat_dim は 0。serving はこの列リストのみで再構築できる。
    assert meta["odds_feat_dim"] == 0
    assert meta["odds_feature_cols"] == []
    assert "odds_win" in meta["horse_feature_cols"]


def test_train_nn_records_loss_shape_args(syn_engine_small, tmp_path, monkeypatch):
    """損失の形を決める引数が meta.json に記録される。

    推論には必要ないが、記録しないと、どの条件で学習したモデルかを後から
    判別できなくなる。確率モデル 20260827T140017-nn は、top-k=5 で学習したことが
    model_runs.notes の手書きメモにしか残っておらず、artifact のみでは判別
    できなかった。
    """
    engine, db_file = syn_engine_small
    monkeypatch.setenv("KEIBA_DATA_DIR", str(tmp_path / "data"))

    result = train_nn(
        db=db_file, train_end=None, valid_months=2, test_months=1,
        loss="plackett_luce", pl_top_k=5, hidden_dim=16, embed_dim=8, n_heads=2,
        batch_size=4, max_epochs=2, device="cpu", monitor="valid_ndcg3",
    )
    meta = json.loads((Path(result["model_dir"]) / "meta.json").read_text())
    assert meta["loss_type"] == "plackett_luce"
    assert meta["pl_top_k"] == 5
    # 関係のない損失の引数は None にして、混同を防ぐ
    assert meta["place_temp"] is None
