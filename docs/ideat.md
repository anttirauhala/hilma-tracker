# Ideat ja myöhemmät parannukset

## Avoimien kilpailutusten ostajahistoria

**Status:** idea / ei toteutettu

Avoimien kilpailutusten yhteydessä (tulevassa UI-välilehdessä ja/tai ilmoituksen detaljinäkymässä) voitaisiin näyttää, mitkä yritykset ovat viimeksi voittaneet **saman ostajan** kilpailutuksia.

Mahdollisia toteutustapoja myöhemmin:

- Näytä ostajan (`buyer`) viimeisimmät voittajat ja voittojen määrä/arvo esimerkiksi viimeisten 12 kk ajalta.
- Yhdistä ostaja ensisijaisesti Y-tunnuksella (`buyer.normalizedBusinessId` / `businessId`) ja vasta toissijaisesti nimellä.
- Hyödynnä olemassa olevaa `Awards`-dataa ja `Companies`-aggregaatteja; backendin `GET /api/open-notices` tai erillinen detail-endpoint voisi palauttaa ostajan viimeaikaiset voittajat.
- Linkitä voittajayritykset yrityssivulle.
- Huomioi, että ostajan nimimuodot ja Y-tunnukset voivat vaihdella; tarvittaessa normalisointi ja fallback-nimihaku.
