var express = require('express');
var router = express.Router();
const { default: mongoose } = require('mongoose');

let { checkLogin } = require('../utils/authHandler.js');
let reservationModel = require('../schemas/reservations');
let cartModel = require('../schemas/cart');
let productModel = require('../schemas/products');
let inventoryModel = require('../schemas/inventories');

function normalizeItems(body) {
    if (Array.isArray(body)) return body;
    if (Array.isArray(body.items)) return body.items;
    return [];
}

async function buildReservationItems(rawItems, session) {
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
        throw new Error('Danh sach san pham khong hop le');
    }

    let grouped = {};
    for (const item of rawItems) {
        if (!item || !item.product || !item.quantity || item.quantity <= 0) {
            throw new Error('Danh sach san pham khong hop le');
        }

        const key = String(item.product);
        grouped[key] = (grouped[key] || 0) + Number(item.quantity);
    }

    let resultItems = [];
    let totalAmount = 0;

    for (const productId of Object.keys(grouped)) {
        const quantity = grouped[productId];

        const product = await productModel.findOne({
            _id: productId,
            isDeleted: false
        }).session(session);

        if (!product) {
            throw new Error('San pham khong ton tai');
        }

        const inventory = await inventoryModel.findOne({
            product: productId
        }).session(session);

        if (!inventory) {
            throw new Error('Khong tim thay ton kho cua san pham');
        }

        if (inventory.stock < quantity) {
            throw new Error('San pham khong du so luong ton kho');
        }

        inventory.stock -= quantity;
        inventory.reserved += quantity;
        await inventory.save({ session });

        const subtotal = quantity * product.price;
        totalAmount += subtotal;

        resultItems.push({
            product: product._id,
            quantity: quantity,
            price: product.price,
            subtotal: subtotal
        });
    }

    return {
        resultItems,
        totalAmount
    };
}

router.get('/', checkLogin, async function (req, res, next) {
    let reservations = await reservationModel.find({
        user: req.userId
    }).populate({
        path: 'items.product',
        select: 'title price'
    });

    res.send(reservations);
});

router.get('/:id', checkLogin, async function (req, res, next) {
    try {
        let reservation = await reservationModel.findOne({
            _id: req.params.id,
            user: req.userId
        }).populate({
            path: 'items.product',
            select: 'title price'
        });

        if (!reservation) {
            res.status(404).send({
                message: 'Reservation not found'
            });
            return;
        }

        res.send(reservation);
    } catch (error) {
        res.status(404).send({
            message: 'Reservation not found'
        });
    }
});

router.post('/reserveACart', checkLogin, async function (req, res, next) {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        let currentCart = await cartModel.findOne({
            user: req.userId
        }).session(session);

        if (!currentCart || currentCart.items.length === 0) {
            throw new Error('Gio hang trong');
        }

        const { resultItems, totalAmount } = await buildReservationItems(currentCart.items, session);

        let reservation = new reservationModel({
            user: req.userId,
            items: resultItems,
            totalAmount: totalAmount,
            status: 'actived',
            ExpiredAt: new Date(Date.now() + 15 * 60 * 1000)
        });

        reservation = await reservation.save({ session });

        currentCart.items = [];
        await currentCart.save({ session });

        await session.commitTransaction();
        session.endSession();

        reservation = await reservation.populate({
            path: 'items.product',
            select: 'title price'
        });

        res.send(reservation);
    } catch (error) {
        await session.abortTransaction();
        session.endSession();
        res.status(400).send({
            message: error.message
        });
    }
});

router.post('/reserveItems', checkLogin, async function (req, res, next) {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        const bodyItems = normalizeItems(req.body);
        const { resultItems, totalAmount } = await buildReservationItems(bodyItems, session);

        let reservation = new reservationModel({
            user: req.userId,
            items: resultItems,
            totalAmount: totalAmount,
            status: 'actived',
            ExpiredAt: new Date(Date.now() + 15 * 60 * 1000)
        });

        reservation = await reservation.save({ session });

        await session.commitTransaction();
        session.endSession();

        reservation = await reservation.populate({
            path: 'items.product',
            select: 'title price'
        });

        res.send(reservation);
    } catch (error) {
        await session.abortTransaction();
        session.endSession();
        res.status(400).send({
            message: error.message
        });
    }
});

router.post('/cancelReserve/:id', checkLogin, async function (req, res, next) {
    try {
        let reservation = await reservationModel.findOne({
            _id: req.params.id,
            user: req.userId
        });

        if (!reservation) {
            res.status(404).send({
                message: 'Reservation not found'
            });
            return;
        }

        if (reservation.status !== 'actived') {
            res.status(400).send({
                message: 'Chi co the huy reservation dang actived'
            });
            return;
        }

        for (const item of reservation.items) {
            let inventory = await inventoryModel.findOne({
                product: item.product
            });

            if (inventory) {
                inventory.stock += item.quantity;
                inventory.reserved = Math.max(0, inventory.reserved - item.quantity);
                await inventory.save();
            }
        }

        reservation.status = 'cancelled';
        await reservation.save();

        reservation = await reservation.populate({
            path: 'items.product',
            select: 'title price'
        });

        res.send(reservation);
    } catch (error) {
        res.status(400).send({
            message: error.message
        });
    }
});

module.exports = router;
