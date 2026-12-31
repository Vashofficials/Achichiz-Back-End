-- The website's main menu, which staff now edit in the admin under Navigation Menus.
--
-- Starts with the links the website had in its code. A header menu that already has links is
-- left alone. The website hides a collection link while the collection has no products.

INSERT INTO menus (key, name) VALUES ('header', 'Main menu') ON CONFLICT (key) DO NOTHING;

WITH header AS (
  SELECT id FROM menus m
   WHERE key = 'header' AND NOT EXISTS (SELECT 1 FROM menu_items i WHERE i.menu_id = m.id)
), roots AS (
  INSERT INTO menu_items (menu_id, label, url, position)
  SELECT header.id, v.label, v.url, v.position
    FROM header, (VALUES
      ('Home', '/', 0),
      ('Best Sellers', '/collections/best-sellers', 1),
      ('Shop', '/collections', 2),
      ('Workspace', '/collections/workspace-collection', 3),
      ('Jewellery', '/collections/jewellery-collection', 4),
      ('Earth & Aroma', '/collections/earth-aroma-collection', 5),
      ('Gifting', NULL, 6),
      ('Gift Hampers', '/hampers', 7),
      ('Corporate Gifting', '/corporate-gifting', 8)
    ) AS v(label, url, position)
  RETURNING id, menu_id, label
)
INSERT INTO menu_items (menu_id, parent_id, label, url, position)
SELECT roots.menu_id, roots.id, v.label, v.url, v.position
  FROM roots JOIN (VALUES
    ('Shop', 'All Collections', '/collections', 0),
    ('Shop', 'Bamboo & Workspace', '/collections/workspace-collection', 1),
    ('Shop', 'Handcrafted Jewellery', '/collections/jewellery-collection', 2),
    ('Shop', 'Earth & Aroma Candles', '/collections/earth-aroma-collection', 3),
    ('Workspace', 'All Workspace', '/collections/workspace-collection', 0),
    ('Workspace', 'Bamboo & Cork', '/collections/bamboo-cork-products', 1),
    ('Jewellery', 'All Jewellery', '/collections/jewellery-collection', 0),
    ('Jewellery', 'Long Necklace Sets', '/collections/long-necklace-sets', 1),
    ('Jewellery', 'Long Necklaces', '/collections/long-necklaces', 2),
    ('Jewellery', 'Short Necklace Sets', '/collections/short-necklace-sets', 3),
    ('Jewellery', 'Temple Jewellery', '/collections/temple-jewellery', 4),
    ('Jewellery', 'Danglers', '/collections/danglers', 5),
    ('Jewellery', 'Jhumkas', '/collections/jhumkas', 6),
    ('Jewellery', 'Drop Earrings', '/collections/drop-earrings', 7),
    ('Earth & Aroma', 'All Candles & Aroma', '/collections/earth-aroma-collection', 0),
    ('Earth & Aroma', 'Candles', '/collections/candles', 1),
    ('Gifting', 'Signature Picks', '/collections/signature-picks', 0),
    ('Gifting', 'Wedding Gifting', '/collections/wedding-gifting', 1)
  ) AS v(parent, label, url, position) ON v.parent = roots.label;
