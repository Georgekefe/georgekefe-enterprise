import admin from "firebase-admin";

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

  try {
    if (!process.env.PAYSTACK_SECRET_KEY ||
        !process.env.FIREBASE_SERVICE_ACCOUNT) {
      throw new Error("Payment service is not configured.");
    }

    const { orderId, email } = JSON.parse(event.body || "{}");

    if (!orderId || !email) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "Order ID and email are required." })
      };
    }

    const database = getDatabase();
    const orderRef = database.collection("orders").doc(orderId);
    const orderSnap = await orderRef.get();

    if (!orderSnap.exists) {
      return {
        statusCode: 404,
        headers,
        body: JSON.stringify({ error: "Order not found." })
      };
    }

    const order = orderSnap.data();

    if (String(order.email || "").toLowerCase() !==
        String(email).trim().toLowerCase()) {
      return {
        statusCode: 403,
        headers,
        body: JSON.stringify({ error: "Email does not match this order." })
      };
    }

    if (order.paymentMethod !== "paystack") {
  return {
    statusCode: 400,
    headers,
    body: JSON.stringify({ error: "This order was not placed for online payment." })
  };
}

if (order.status !== "Pending") {
  return {
    statusCode: 409,
    headers,
    body: JSON.stringify({ error: "This order is no longer pending." })
  };
}

if (order.paymentStatus !== "unpaid") {
  return {
    statusCode: 409,
    headers,
    body: JSON.stringify({ error: "This order cannot start another payment." })
  };
}

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
  return {
    statusCode: 400,
    headers,
    body: JSON.stringify({ error: "Please provide a valid email address." })
  };
}

    if (!Array.isArray(order.items) || order.items.length === 0) {
      throw new Error("Order has no valid items.");
    }

    let total = 0;

    for (const item of order.items) {
      if (!item.productId || !Number.isInteger(Number(item.quantity)) ||
          Number(item.quantity) < 1) {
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
      const price = Number(product.price);

      if (!Number.isFinite(price) || price < 0) {
        throw new Error("Invalid product price.");
      }

      total += price * Number(item.quantity);
    }

    if (!Number.isFinite(total) || total <= 0) {
      throw new Error("Invalid payment amount.");
    }

    const reference = "GKE-" + orderId + "-" + Date.now() + "-" +
  Math.random().toString(36).slice(2, 10);

    const response = await fetch(
      "https://api.paystack.co/transaction/initialize",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          email: String(email).trim(),
          amount: Math.round(total * 100),
          currency: "NGN",
          reference,
          callback_url:
            "https://georgekefe-enterprise.netlify.app/.netlify/functions/paystack-verify"
        })
      }
    );

    const result = await response.json();

    if (!response.ok || !result.status) {
      throw new Error(result.message || "Paystack could not start payment.");
    }

    await database.runTransaction(async (transaction) => {
  const latest = await transaction.get(orderRef);

  if (!latest.exists ||
      latest.data().paymentStatus !== "unpaid" ||
      latest.data().status !== "Pending" ||
      latest.data().paymentMethod !== "paystack") {
    throw new Error("This order is no longer available for payment.");
  }

  transaction.update(orderRef, {
    paymentStatus: "pending",
    paymentReference: reference,
    paymentAmount: total,
    paymentCurrency: "NGN"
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
        error: "Payment could not be started. Please try again."
      })
    };
  }
};
