from __future__ import annotations

import os
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from backend.ranks import compute_rank


class HouseScheduleApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        os.environ["HOUSE_DATA_DIR"] = self._tmp.name

        import backend.db as db_mod
        import backend.main as main_mod

        db_mod.DATA_DIR = Path(self._tmp.name)
        db_mod.DB_PATH = db_mod.DATA_DIR / "house_schedule.db"
        db_mod.init_db()

        self.db_mod = db_mod
        self.app = main_mod.app
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_progressive_rank_tiers(self) -> None:
        self.assertEqual(compute_rank(0)["full_name"], "Đồng V")
        self.assertEqual(compute_rank(20)["full_name"], "Đồng IV")
        self.assertEqual(compute_rank(100)["full_name"], "Bạc V")
        self.assertEqual(compute_rank(140)["full_name"], "Bạc IV")
        self.assertEqual(compute_rank(300)["full_name"], "Vàng V")
        self.assertEqual(compute_rank(600)["full_name"], "Bạch Kim V")
        self.assertEqual(compute_rank(1000)["full_name"], "Kim Cương V")
        self.assertEqual(compute_rank(1500)["full_name"], "Cao Thủ V")
        self.assertEqual(compute_rank(2200)["full_name"], "Át Chủ Bài ★")
        self.assertEqual(compute_rank(3200)["full_name"], "Chí Tôn")

    def test_auth_gate_registration_duplicate_block_and_isolated_settings(self) -> None:
        # Unauthenticated bootstrap hides main data behind auth gate
        anon = self.client.get("/api/bootstrap").json()
        self.assertFalse(anon["authenticated"])
        self.assertIsNone(anon["current_user"])

        # Cannot access mutations without registering
        unauth_reg = self.client.post(
            "/api/assignments/register",
            json={"day_of_week": 0, "chore_id": 1},
        )
        self.assertEqual(unauth_reg.status_code, 401)

        # Register account 1
        r1 = self.client.post(
            "/api/auth/register",
            json={"username": "minh99", "name": "Minh", "password": "secret123"},
        )
        self.assertEqual(r1.status_code, 200)

        # Duplicate registration blocked
        dup_user = self.client.post(
            "/api/auth/register",
            json={"username": "MINH99", "name": "Minh Khác", "password": "pass123"},
        )
        self.assertEqual(dup_user.status_code, 409)
        dup_name = self.client.post(
            "/api/auth/register",
            json={"username": "minh_other", "name": "Minh", "password": "pass123"},
        )
        self.assertEqual(dup_name.status_code, 409)

        # Personal theme saved only to Minh
        pref1 = self.client.patch(
            "/api/me/preferences",
            json={"theme_preference": "dark"},
        )
        self.assertEqual(pref1.status_code, 200)
        self.assertEqual(pref1.json()["member"]["theme_preference"], "dark")

        # Register account 2 in a separate client -> still has 'auto' theme
        c2 = TestClient(self.app)
        r2 = c2.post(
            "/api/auth/register",
            json={"username": "lan88", "name": "Lan", "password": "secret456"},
        )
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.json()["member"]["theme_preference"], "auto")

        # Verify Minh still has 'dark' after logout & re-login
        self.client.post("/api/auth/logout")
        self.assertFalse(self.client.get("/api/bootstrap").json()["authenticated"])
        login = self.client.post(
            "/api/auth/login",
            json={"username": "minh99", "password": "secret123"},
        )
        self.assertEqual(login.status_code, 200)
        self.assertEqual(login.json()["member"]["theme_preference"], "dark")

    def test_nine_chores_and_area_details_seeded(self) -> None:
        self.client.post(
            "/api/auth/register",
            json={"username": "an01", "name": "An", "password": "pass123"},
        )
        boot = self.client.get("/api/bootstrap").json()
        self.assertTrue(boot["authenticated"])
        chores = boot["chores"]
        titles = [c["title"] for c in chores]
        self.assertEqual(
            titles,
            [
                "Nấu bữa sáng",
                "Nấu bữa tối",
                "Dọn dẹp tầng 1",
                "Đổ rác tầng 1",
                "Dọn nhà vệ sinh tầng 1",
                "Dọn dẹp tầng trệt",
                "Đổ rác tầng trệt",
                "Dọn nhà vệ sinh tầng trệt",
                "Dọn dẹp phòng bếp",
            ],
        )
        by_title = {c["title"]: c for c in chores}
        self.assertIn("ban công", by_title["Dọn dẹp tầng 1"]["area_details"])
        self.assertIn("cầu thang", by_title["Dọn dẹp tầng 1"]["area_details"])
        self.assertIn("hiên", by_title["Dọn dẹp tầng trệt"]["area_details"])

    def test_no_cancel_others_and_cooking_cover_debt_flow(self) -> None:
        c1 = TestClient(self.app)
        c2 = TestClient(self.app)
        c3 = TestClient(self.app)

        m1 = c1.post(
            "/api/auth/register",
            json={"username": "minh", "name": "Minh", "password": "pass1"},
        ).json()["member"]
        m2 = c2.post(
            "/api/auth/register",
            json={"username": "lan", "name": "Lan", "password": "pass2"},
        ).json()["member"]
        c3.post(
            "/api/auth/register",
            json={"username": "tuan", "name": "Tuấn", "password": "pass3"},
        )

        boot = c1.get("/api/bootstrap").json()
        week_start = boot["week_start_date"]
        cook_dinner = next(c for c in boot["chores"] if c["title"] == "Nấu bữa tối")

        # Minh registers Nấu bữa tối
        reg = c1.post(
            "/api/assignments/register",
            json={"week_start_date": week_start, "day_of_week": 2, "chore_id": cook_dinner["id"]},
        ).json()
        a_id = reg["assignments"][0]["id"]

        # Lan CANNOT unregister Minh's schedule
        forbid = c2.post("/api/assignments/unregister", json={"assignment_id": a_id})
        self.assertEqual(forbid.status_code, 403)

        # Minh asks Lan to cook in his place (reassign) -> pending until Lan approves
        req_res = c1.post(
            "/api/schedule-requests",
            json={
                "request_type": "reassign",
                "assignment_id": a_id,
                "new_member_id": m2["id"],
                "message": "Mình về muộn nấu hộ nhé",
            },
        ).json()
        req_id = req_res["change_requests"][0]["id"]

        # Before Lan approves, assignment still belongs to Minh
        self.assertEqual(req_res["assignments"][0]["member_id"], m1["id"])

        # Lan approves -> slot moves to Lan, covering_for_name = Minh, and cooking debt created!
        approved = c2.post(
            f"/api/schedule-requests/{req_id}/respond",
            json={"decision": "approve"},
        ).json()
        updated_slot = approved["assignments"][0]
        self.assertEqual(updated_slot["member_id"], m2["id"])
        self.assertEqual(updated_slot["covering_for_name"], "Minh")
        self.assertEqual(len(approved["cooking_debts"]), 1)
        debt = approved["cooking_debts"][0]
        self.assertEqual(debt["debtor_name"], "Minh")
        self.assertEqual(debt["creditor_name"], "Lan")
        self.assertEqual(debt["status"], "owed")

        # Third account (Tuấn) sees covering_for_name = Minh on that slot!
        boot_c3 = c3.get("/api/bootstrap").json()
        self.assertEqual(boot_c3["assignments"][0]["covering_for_name"], "Minh")

        # Tuấn cannot settle Minh & Lan's debt
        debt_forbid = c3.post(f"/api/cooking-debts/{debt['id']}/toggle")
        self.assertEqual(debt_forbid.status_code, 403)

        # Lan (or Minh) marks dedicated check-off box as settled
        settled = c2.post(f"/api/cooking-debts/{debt['id']}/toggle").json()
        self.assertEqual(settled["cooking_debts"][0]["status"], "settled")


if __name__ == "__main__":
    unittest.main()
