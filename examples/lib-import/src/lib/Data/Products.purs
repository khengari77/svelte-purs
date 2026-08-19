module Data.Products where

import Prelude
import Data.Array (filter, head)
import Data.Maybe (fromMaybe)

type Product =
  { sku :: String
  , name :: String
  , price :: Int
  }

products :: Array Product
products =
  [ { sku: "a", name: "Wool Socks", price: 18 }
  , { sku: "b", name: "Linen Shirt", price: 45 }
  , { sku: "c", name: "Canvas Tote", price: 32 }
  ]

findProduct :: String -> Array Product -> Product
findProduct sku = fromMaybe { sku: "?", name: "Unknown", price: 0 } <<< head <<< filter (\p -> p.sku == sku)

formatPrice :: Int -> String
formatPrice p = "$" <> show p

lineTotal :: Int -> Int -> Int
lineTotal price qty = price * qty
