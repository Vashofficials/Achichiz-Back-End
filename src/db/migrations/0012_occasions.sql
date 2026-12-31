-- Occasions staff can show or hide.
--
-- The website's occasion list was fixed in its code. These rows put the same 54 occasions
-- under "Occasion Pages" in the admin: published shows an occasion, draft or archived hides it,
-- and the linked collection decides its products.
--
-- An occasion staff already created keeps its own title and status.

INSERT INTO content_pages (slug, kind, title, status, published_at, collection_id)
SELECT o.slug, 'occasion', o.title, 'published', now(),
       (SELECT c.id FROM collections c
         WHERE c.handle IN (o.slug, 'festivals-' || o.slug) AND c.deleted_at IS NULL
         ORDER BY c.handle = o.slug DESC LIMIT 1)
FROM (VALUES
  ('wedding', 'Wedding'),
  ('anniversary', 'Anniversary'),
  ('birthday', 'Birthday'),
  ('engagement', 'Engagement'),
  ('housewarming', 'Housewarming'),
  ('baby-shower', 'Baby Shower'),
  ('new-baby', 'New Baby'),
  ('graduation', 'Graduation'),
  ('retirement', 'Retirement'),
  ('thank-you', 'Thank You'),
  ('new-year', 'New Year'),
  ('lohri', 'Lohri'),
  ('makar-sankranti', 'Makar Sankranti'),
  ('pongal', 'Pongal'),
  ('magh-bihu', 'Magh Bihu'),
  ('vasant-panchami', 'Vasant Panchami'),
  ('maha-shivaratri', 'Maha Shivaratri'),
  ('holi', 'Holi'),
  ('ugadi', 'Ugadi'),
  ('gudi-padwa', 'Gudi Padwa'),
  ('eid-al-fitr', 'Eid al-Fitr'),
  ('ram-navami', 'Ram Navami'),
  ('mahavir-jayanti', 'Mahavir Jayanti'),
  ('easter', 'Easter'),
  ('baisakhi', 'Baisakhi'),
  ('vishu', 'Vishu'),
  ('poila-baisakh', 'Poila Baisakh'),
  ('akshaya-tritiya', 'Akshaya Tritiya'),
  ('buddha-purnima', 'Buddha Purnima'),
  ('eid-al-adha', 'Eid al-Adha'),
  ('rath-yatra', 'Rath Yatra'),
  ('raksha-bandhan', 'Raksha Bandhan'),
  ('independence-day', 'Independence Day'),
  ('janmashtami', 'Janmashtami'),
  ('hartalika-teej', 'Hartalika Teej'),
  ('ganesh-chaturthi', 'Ganesh Chaturthi'),
  ('onam', 'Onam'),
  ('navratri', 'Navratri'),
  ('durga-puja', 'Durga Puja'),
  ('dussehra', 'Dussehra'),
  ('karwa-chauth', 'Karwa Chauth'),
  ('dhanteras', 'Dhanteras'),
  ('diwali', 'Diwali'),
  ('bhai-dooj', 'Bhai Dooj'),
  ('chhath-puja', 'Chhath Puja'),
  ('guru-nanak-jayanti', 'Guru Nanak Jayanti'),
  ('christmas', 'Christmas'),
  ('valentines-day', 'Valentine''s Day'),
  ('womens-day', 'Women''s Day'),
  ('mothers-day', 'Mother''s Day'),
  ('fathers-day', 'Father''s Day'),
  ('friendship-day', 'Friendship Day'),
  ('teachers-day', 'Teachers'' Day'),
  ('childrens-day', 'Children''s Day')
) AS o (slug, title)
ON CONFLICT (slug) WHERE deleted_at IS NULL DO NOTHING;
