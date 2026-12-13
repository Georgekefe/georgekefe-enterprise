
import admin from "firebase-admin";
import { randomUUID } from "node:crypto";

let db;

function getDatabase() {
  if (!admin.apps.length) {
    const serviceAccount = JSON.parse(
      process.env.FIREBASE_SERVICE_ACCOUNT
    );

    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
  }

  if (!db) db = admin.firestore();
  return db;
}

export const handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method not allowed." })
    };
  }

  let database;
  let orderRef;
  let reference;
  let lockToken;

  try {
    if (
      !process.env.PAYSTACK_SECRET_KEY ||
      !process.env.FIREBASE_SERVICE_ACCOUNT
    ) {
      throw new Error("Payment service is not configured.");
    }

    const { orderId, email } = JSON.parse(event.body || "{}");
    const cleanEmail = String(email || "").trim().toLowerCase();

    if (
      !orderId ||
      !cleanEmail ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)
    ) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({
          error: "A valid order ID and email are required."
        })
      };
    }

    database = getDatabase();
    orderRef = database.collection("orders").doc(orderId);

    const orderSnap = await orderRef.get();

    if (!orderSnap.exists) {
      return {
        statusCode: 404,
        headers,
        body: JSON.stringify({ error: "Order not found." })
      };
    }

    const order = orderSnap.data();

    if (
      String(order.email || "").trim().toLowerCase() !== cleanEmail
    ) {
      return {
        statusCode: 403,
        headers,
        body: JSON.stringify({
          error: "Email does not match this order."
        })
      };
    }

    if (
      order.paymentMethod !== "paystack" ||
      order.status !== "Pending"
    ) {
      return {
        statusCode: 409,
        headers,
        body: JSON.stringify({
          error: "This order is not available for online payment."
        })
      };
    }

    if (order.paymentStatus !== "unpaid") {
      return {
        statusCode: 409,
        headers,
        body: JSON.stringify({
          error: "A payment attempt already exists or is being checked. Please contact the shop if necessary."
        })
      };
    }

    if (
  !Array.isArray(order.items) ||
  order.items.length === 0 ||
  order.items.length > 30
) {
      throw new Error("Order has no valid items.");
    }
const productIds = order.items.map(item => item.productId);

if (
  productIds.some(id => typeof id !== "string" || !id.trim()) ||
  new Set(productIds).size !== productIds.length
) {
  throw new Error("Invalid or duplicate products in this order.");
}
    let total = 0;
const verifiedItems = [];

for (const item of order.items) {
  const quantity = Number(item.quantity);

  if (
    !item.productId ||
    !Number.isInteger(quantity) ||
quantity < 1 ||
quantity > 100
  ) {
    throw new Error("Invalid order item.");
  }

  const productSnap = await database
    .collection("products")
    .doc(item.productId)
    .get();

  if (!productSnap.exists) {
    throw new Error("A product in this order is no longer available.");
  }

  const product = productSnap.data();

if (
  typeof product.name !== "string" ||
  !product.name.trim()
) {
  throw new Error("Invalid product information.");
}

const stock = Number(product.qty);

if (
  !Number.isInteger(stock) ||
  stock < 0 ||
  stock < quantity
) {
  throw new Error(
    "Insufficient or invalid stock for " + product.name + "."
  );
}

const price = Number(product.price);

if (
  !Number.isFinite(price) ||
  price < 0
) {
  throw new Error("Invalid product information.");
}

  total += price * quantity;

  verifiedItems.push({
    productId: item.productId,
    name: product.name,
    price,
    quantity
  });
}

if (!Number.isFinite(total) || total <= 0) {
  throw new Error("Invalid payment amount.");
}

    reference = "GKE-" + orderId + "-" + randomUUID();
    lockToken = randomUUID();

    // Reserve this order before contacting Paystack.
    await database.runTransaction(async (transaction) => {
      const latest = await transaction.get(orderRef);

      if (!latest.exists) {
        throw new Error("Order not found.");
      }

      const current = latest.data();

      if (
        current.status !== "Pending" ||
        current.paymentMethod !== "paystack" ||
        current.paymentStatus !== "unpaid" ||
        String(current.email || "").trim().toLowerCase() !== cleanEmail
      ) {
        throw new Error(
          "This order already has a payment attempt or is unavailable."
        );
      }

      transaction.update(orderRef, {
  items: verifiedItems,
  total,
  paymentStatus: "initializing",
  paymentReference: reference,
  paymentAmount: total,
  paymentCurrency: "NGN",
  paymentLockToken: lockToken,
  paymentStartedAt: Date.now()
});
    });

    const response = await fetch(
      "https://api.paystack.co/transaction/initialize",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          email: cleanEmail,
          amount: Math.round(total * 100),
          currency: "NGN",
          reference,
          callback_url:
            "https://georgekefe-enterprise.netlify.app/.netlify/functions/paystack-verify"
        })
      }
    );

    let result;

try {
  result = await response.json();
} catch {
  throw new Error(
    "Paystack response could not be read. Payment status requires checking."
  );
}

    if (
      !response.ok ||
      !result.status ||
      !result.data?.authorization_url
    ) {
      // Release the reservation only after a definite Paystack rejection.
      if (response.ok && result.status === false) {
        await database.runTransaction(async (transaction) => {
          const latest = await transaction.get(orderRef);

          if (
            latest.exists &&
            latest.data().paymentStatus === "initializing" &&
            latest.data().paymentLockToken === lockToken &&
            latest.data().paymentReference === reference
          ) {
            transaction.update(orderRef, {
              paymentStatus: "unpaid",
              paymentReference: admin.firestore.FieldValue.delete(),
              paymentAmount: admin.firestore.FieldValue.delete(),
              paymentCurrency: admin.firestore.FieldValue.delete(),
              paymentLockToken: admin.firestore.FieldValue.delete(),
              paymentStartedAt: admin.firestore.FieldValue.delete()
            });
          }
        });
      }

      throw new Error("Paystack could not initialize this payment.");
    }

    // Confirm the reservation still belongs to this request.
    await database.runTransaction(async (transaction) => {
      const latest = await transaction.get(orderRef);

      if (
        !latest.exists ||
        latest.data().paymentStatus !== "initializing" ||
        latest.data().paymentLockToken !== lockToken ||
        latest.data().paymentReference !== reference
      ) {
        throw new Error("Payment initialization state changed.");
      }

      transaction.update(orderRef, {
        paymentStatus: "pending",
        paymentLockToken: admin.firestore.FieldValue.delete()
      });
    });

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        authorization_url: result.data.authorization_url
      })
    };

  } catch (error) {
    console.error("Paystack initialization error:", error);

    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "Payment could not be started. Please contact the shop before trying again."
      })
    };
  }
};
         
